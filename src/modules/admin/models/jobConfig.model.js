import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Per-job runtime configuration, one document per job key.
 *
 * The job's code carries its default schedule; this document overrides it. That
 * split is the point: the store owner can pause the abandoned-cart push or move
 * the daily digest to a different hour from the admin panel, without a deploy.
 *
 * A missing document means "use the code defaults" — jobs work before anyone
 * has ever opened the Automation tab.
 */
const jobConfigSchema = new Schema(
  {
    _id: { type: String }, // the job key, e.g. "abandoned-cart"
    enabled: { type: Boolean, default: true },
    // Cron expression override. Null = use the job's built-in schedule.
    schedule: { type: String, default: null },
    // Free-form per-job knobs (thresholds, windows) surfaced in the admin UI.
    params: { type: Schema.Types.Mixed, default: {} },
    lastRunAt: { type: Date, default: null },
    lastStatus: { type: String, enum: ["ok", "failed", "skipped", null], default: null },
    lastDurationMs: { type: Number, default: null },
    lastAffected: { type: Number, default: null },
    lastError: { type: String, default: null },
    runCount: { type: Number, default: 0 },
    // Cross-instance run lock (see scheduler.service.js → acquireRunLock).
    // Every API instance schedules every job, so with two replicas — or the old
    // and new host overlapping during a migration — each tick fires twice.
    // Whichever instance claims this lease runs the tick; the others skip it.
    lockedUntil: { type: Date, default: null }, // set while a run is in progress
    lockedBy: { type: String, default: null },
    // Scheduled ticks only: blocks other instances from re-running the tick
    // that just finished. A manual "Run now" ignores it.
    tickHeldUntil: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, _id: false },
);

const JobConfig = mongoose.models.JobConfig || mongoose.model("JobConfig", jobConfigSchema);
export default JobConfig;
