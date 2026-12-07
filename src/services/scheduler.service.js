import os from "node:os";
import cron from "node-cron";
import env from "../config/env.js";
import logger from "../config/logger.js";
import JobConfig from "../modules/admin/models/jobConfig.model.js";
import JobRun from "../modules/admin/models/jobRun.model.js";
import JOBS, { jobByKey } from "../jobs/index.js";

/**
 * Cron scheduler for the marketing and housekeeping jobs in src/jobs/.
 *
 * This replaced a setInterval loop that ran three fixed jobs. The interval
 * approach was right while everything was "every N minutes" polling and is
 * wrong now: these jobs have to fire at specific local times ("Friday 11:00
 * IST", "daily at 21:30"), be individually paused from the admin panel, and be
 * re-scheduled without a deploy. Expressing any of that on setInterval means
 * reimplementing cron badly, so node-cron earns its place in package.json.
 *
 * Responsibilities kept here, out of every job:
 *   - overlap guard, so a slow run never stacks on itself
 *   - duration timing and a JobRun audit row per execution
 *   - catch-all error handling, so one broken job can't take the process down
 *   - honouring the enabled flag and schedule override in JobConfig
 */

/** Identifies this process in JobConfig.lockedBy. */
const INSTANCE_ID = `${os.hostname()}:${process.pid}`;
// Upper bound on one run. A lease is normally released when the run ends; this
// only matters if the process dies mid-run, so the job is not stuck forever.
const RUN_LEASE_MS = 30 * 60_000;
// After a *scheduled* run, other instances may not run that job until 50 s past
// its start. Replicas' clocks differ by a few hundred ms, so without this a
// slower instance could run the same tick again the moment a fast job finished.
// 50 s is below the shortest schedule in src/jobs/ (every minute), so the next
// tick is never held. Manual runs ignore it, so "Run now" always works.
const TICK_HOLD_MS = 50_000;

const free = (field, now) => ({ $or: [{ [field]: null }, { [field]: { $lte: now } }] });

/**
 * Claim the cross-instance lease for one job. Atomic: the filter only matches
 * a free lease, and when the document exists but is held, the upsert collides
 * on _id (E11000), which means "someone else has it".
 */
export const acquireRunLock = async (key, trigger) => {
  const now = new Date();
  const conditions = [free("lockedUntil", now)];
  if (trigger === "schedule") conditions.push(free("tickHeldUntil", now));
  try {
    const doc = await JobConfig.findOneAndUpdate(
      { _id: key, $and: conditions },
      { $set: { lockedUntil: new Date(now.getTime() + RUN_LEASE_MS), lockedBy: INSTANCE_ID } },
      { upsert: true, new: true, projection: { _id: 1 } },
    ).lean();
    return Boolean(doc);
  } catch (err) {
    if (err?.code === 11000) return false;
    throw err;
  }
};

const releaseRunLock = (key, startedAt, trigger) =>
  JobConfig.updateOne(
    { _id: key, lockedBy: INSTANCE_ID },
    {
      $set: {
        lockedUntil: null,
        ...(trigger === "schedule" ? { tickHeldUntil: new Date(startedAt.getTime() + TICK_HOLD_MS) } : {}),
      },
    },
  ).catch((err) => logger.error({ err, job: key }, "scheduler: failed to release run lock"));

const tasks = new Map(); // key → node-cron task
const inFlight = new Set(); // keys currently executing
let started = false;

/** Config for one job, falling back to the values declared in its definition. */
const configFor = async (job) => {
  const doc = await JobConfig.findById(job.key).lean();
  return {
    enabled: doc?.enabled ?? job.defaultEnabled ?? true,
    schedule: doc?.schedule || job.schedule,
    params: doc?.params ?? {},
  };
};

/**
 * Run one job with the full wrapper. Never throws — a failing job records its
 * error and the scheduler carries on.
 */
export const runJob = async (key, { trigger = "schedule" } = {}) => {
  const job = jobByKey(key);
  if (!job) throw new Error(`Unknown job: ${key}`);

  // A job that overruns its own interval would otherwise start again on top of
  // itself, double-sending every push it had not yet recorded.
  if (inFlight.has(key)) {
    logger.warn({ job: key }, "scheduler: skipped — previous run still in flight");
    await JobConfig.updateOne(
      { _id: key },
      { $set: { lastStatus: "skipped", lastRunAt: new Date() } },
      { upsert: true },
    );
    return { status: "skipped", affected: 0 };
  }

  inFlight.add(key);
  const startedAt = new Date();

  // Another instance owns this tick (or is still running the job). Not an
  // error and not worth a "skipped" status — that would overwrite the status
  // the running instance is about to write.
  let locked = false;
  try {
    locked = await acquireRunLock(key, trigger);
  } catch (err) {
    inFlight.delete(key);
    logger.error({ err, job: key }, "scheduler: could not take run lock");
    return { status: "failed", affected: 0, error: String(err?.message ?? err) };
  }
  if (!locked) {
    inFlight.delete(key);
    logger.debug({ job: key, trigger }, "scheduler: another instance holds this job");
    return { status: "skipped", affected: 0, reason: "locked" };
  }

  let run;
  try {
    run = await JobRun.create({ jobKey: key, trigger, startedAt, status: "running" });
  } catch (err) {
    inFlight.delete(key);
    await releaseRunLock(key, startedAt, trigger);
    throw err;
  }

  try {
    const { params } = await configFor(job);
    const result = (await job.handler({ params, logger })) ?? {};
    const durationMs = Date.now() - startedAt.getTime();
    const affected = result.affected ?? 0;

    await Promise.all([
      JobRun.updateOne(
        { _id: run._id },
        {
          $set: {
            status: "ok",
            finishedAt: new Date(),
            durationMs,
            affected,
            detail: result.detail ?? {},
          },
        },
      ),
      JobConfig.updateOne(
        { _id: key },
        {
          $set: {
            lastRunAt: startedAt,
            lastStatus: "ok",
            lastDurationMs: durationMs,
            lastAffected: affected,
            lastError: null,
          },
          $inc: { runCount: 1 },
        },
        { upsert: true },
      ),
    ]);

    if (affected) logger.info({ job: key, affected, durationMs }, "scheduler: job completed");
    return { status: "ok", affected, detail: result.detail ?? {}, durationMs };
  } catch (err) {
    const durationMs = Date.now() - startedAt.getTime();
    logger.error({ err, job: key }, "scheduler: job failed");
    await Promise.all([
      JobRun.updateOne(
        { _id: run._id },
        { $set: { status: "failed", finishedAt: new Date(), durationMs, error: String(err?.message ?? err) } },
      ),
      JobConfig.updateOne(
        { _id: key },
        {
          $set: {
            lastRunAt: startedAt,
            lastStatus: "failed",
            lastDurationMs: durationMs,
            lastError: String(err?.message ?? err),
          },
          $inc: { runCount: 1 },
        },
        { upsert: true },
      ),
    ]);
    return { status: "failed", affected: 0, error: String(err?.message ?? err) };
  } finally {
    inFlight.delete(key);
    await releaseRunLock(key, startedAt, trigger);
  }
};

/** Manual "Run now" from the admin panel. */
export const runJobNow = (key) => runJob(key, { trigger: "manual" });

const unschedule = (key) => {
  const task = tasks.get(key);
  if (task) {
    task.stop();
    tasks.delete(key);
  }
};

/** (Re)register one job against node-cron using its current config. */
export const scheduleJob = async (job) => {
  unschedule(job.key);
  const { enabled, schedule } = await configFor(job);
  if (!enabled) return false;

  if (!cron.validate(schedule)) {
    logger.error({ job: job.key, schedule }, "scheduler: invalid cron expression — job not scheduled");
    return false;
  }

  const task = cron.schedule(schedule, () => runJob(job.key), {
    scheduled: true,
    timezone: env.CRON_TIMEZONE,
  });
  tasks.set(job.key, task);
  return true;
};

/** Apply a config change immediately, without a restart. */
export const rescheduleJob = async (key) => {
  const job = jobByKey(key);
  if (!job) throw new Error(`Unknown job: ${key}`);
  return scheduleJob(job);
};

export async function startScheduler() {
  if (started) return;
  if (!env.CRON_ENABLED) {
    logger.warn("Scheduler disabled (CRON_ENABLED=false) — no jobs will run.");
    return;
  }
  started = true;

  let count = 0;
  for (const job of JOBS) {
    if (await scheduleJob(job)) count += 1;
  }
  logger.info(
    { scheduled: count, total: JOBS.length, timezone: env.CRON_TIMEZONE },
    "Scheduler started.",
  );
}

export function stopScheduler() {
  for (const task of tasks.values()) task.stop();
  tasks.clear();
  started = false;
}

/** Job definitions joined to their stored config — powers the Automation tab. */
export const getJobStatus = async () => {
  const configs = await JobConfig.find().lean();
  const byKey = new Map(configs.map((c) => [c._id, c]));
  return JOBS.map((j) => {
    const c = byKey.get(j.key);
    return {
      key: j.key,
      title: j.title,
      description: j.description,
      category: j.category,
      schedule: c?.schedule || j.schedule,
      defaultSchedule: j.schedule,
      enabled: c?.enabled ?? j.defaultEnabled ?? true,
      params: c?.params ?? {},
      lastRunAt: c?.lastRunAt ?? null,
      lastStatus: c?.lastStatus ?? null,
      lastDurationMs: c?.lastDurationMs ?? null,
      lastAffected: c?.lastAffected ?? null,
      lastError: c?.lastError ?? null,
      runCount: c?.runCount ?? 0,
      // Any instance: the run lock is held while a run is in progress, so the
      // admin panel sees it even when its request lands on another replica.
      running: inFlight.has(j.key) || Boolean(c?.lockedUntil && new Date(c.lockedUntil) > new Date()),
    };
  });
};
