import cron from "node-cron";
import ApiError from "../../../utils/ApiError.js";
import JobConfig from "../models/jobConfig.model.js";
import JobRun from "../models/jobRun.model.js";
import { writeAudit } from "../models/auditLog.model.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { getJobStatus, rescheduleJob, runJobNow } from "../../../services/scheduler.service.js";
import { jobByKey } from "../../../jobs/index.js";

export const listJobs = async () => {
  const jobs = await getJobStatus();
  return {
    data: jobs,
    meta: {
      total: jobs.length,
      enabled: jobs.filter((j) => j.enabled).length,
      categories: [...new Set(jobs.map((j) => j.category))],
    },
  };
};

export const updateJob = async (key, patch, req) => {
  const job = jobByKey(key);
  if (!job) throw ApiError.notFound("NOT_FOUND", `Unknown job: ${key}`);

  // Reject a bad expression here rather than at schedule time — otherwise the
  // save appears to succeed and the job silently stops running.
  if (patch.schedule && !cron.validate(patch.schedule)) {
    throw ApiError.badRequest("INVALID_SCHEDULE", `"${patch.schedule}" is not a valid cron expression`, {
      field: "schedule",
    });
  }

  const set = {};
  if (patch.enabled !== undefined) set.enabled = patch.enabled;
  if (patch.schedule !== undefined) set.schedule = patch.schedule || null;
  if (patch.params !== undefined) set.params = patch.params;

  await JobConfig.updateOne({ _id: key }, { $set: set }, { upsert: true });
  // Apply immediately: a toggle the operator has to restart the server to see
  // take effect reads as broken.
  await rescheduleJob(key);

  await writeAudit({
    req,
    action: "automation.job.update",
    resource: "job",
    resourceId: key,
    after: set,
  });

  const jobs = await getJobStatus();
  return jobs.find((j) => j.key === key);
};

export const runJob = async (key, req) => {
  if (!jobByKey(key)) throw ApiError.notFound("NOT_FOUND", `Unknown job: ${key}`);
  await writeAudit({ req, action: "automation.job.run", resource: "job", resourceId: key });
  const result = await runJobNow(key);
  return { key, ...result };
};

export const listRuns = async (q) => {
  const { page, limit, skip } = parsePagination(q, { defLimit: 25, maxLimit: 100 });
  const filter = {};
  if (q.jobKey) filter.jobKey = q.jobKey;
  if (q.status) filter.status = q.status;

  const [docs, total] = await Promise.all([
    JobRun.find(filter).sort({ startedAt: -1 }).skip(skip).limit(limit).lean(),
    JobRun.countDocuments(filter),
  ]);
  return {
    data: docs.map((d) => ({ ...d, id: String(d._id) })),
    meta: buildMeta(page, limit, total),
  };
};
