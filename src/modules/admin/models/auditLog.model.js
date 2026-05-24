import mongoose from "mongoose";
import { ulid } from "ulid";

const { Schema } = mongoose;

const newAuditId = () => `al_${ulid()}`;

const auditLogSchema = new Schema(
  {
    _id: { type: String, default: newAuditId },
    actorId: { type: String, default: null, index: true },
    actorName: { type: String, default: null },
    actorRole: { type: String, default: null },
    action: { type: String, required: true, index: true },
    resource: { type: String, required: true, index: true },
    resourceId: { type: String, default: null, index: true },
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
    meta: { type: Schema.Types.Mixed, default: null },
    ip: { type: String, default: null },
    userAgent: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

auditLogSchema.index({ resource: 1, resourceId: 1, createdAt: -1 });

const AuditLog = mongoose.models.AuditLog || mongoose.model("AuditLog", auditLogSchema);

export const writeAudit = async ({
  req,
  action,
  resource,
  resourceId = null,
  before = null,
  after = null,
  meta = null,
}) => {
  try {
    await AuditLog.create({
      actorId: req?.admin?.id ?? null,
      actorName: req?.admin?.name ?? null,
      actorRole: req?.admin?.role ?? null,
      action,
      resource,
      resourceId,
      before,
      after,
      meta,
      ip: req?.ip ?? null,
      userAgent: req?.get?.("user-agent") ?? null,
    });
  } catch {
    // audit logging is best-effort
  }
};

export default AuditLog;
