import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Audit trail of scheduler executions. Without it a marketing push that went to
 * nobody is indistinguishable from one that never ran, and there is no way to
 * answer "why did customers get this at 3am".
 *
 * TTL-expired after 30 days — this is operational history, not a ledger.
 */
const jobRunSchema = new Schema(
  {
    jobKey: { type: String, required: true, index: true },
    trigger: { type: String, enum: ["schedule", "manual"], default: "schedule" },
    startedAt: { type: Date, required: true, default: () => new Date() },
    finishedAt: { type: Date, default: null },
    durationMs: { type: Number, default: null },
    status: { type: String, enum: ["running", "ok", "failed", "skipped"], default: "running" },
    // What the job actually did — pushes sent, rows updated. Surfaced in the
    // admin list so "ran fine" and "ran fine and did nothing" are separable.
    affected: { type: Number, default: 0 },
    detail: { type: Schema.Types.Mixed, default: {} },
    error: { type: String, default: null },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
      index: { expires: 0 },
    },
  },
  { versionKey: false },
);

jobRunSchema.index({ jobKey: 1, startedAt: -1 });

const JobRun = mongoose.models.JobRun || mongoose.model("JobRun", jobRunSchema);
export default JobRun;
