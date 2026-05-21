import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Refresh-token store. In production the spec puts these in Redis; we keep a
 * Mongo collection as the source of truth (works whether or not Redis is
 * enabled) and use a TTL index to expire stale rows automatically.
 */
const refreshTokenSchema = new Schema(
  {
    jti: { type: String, required: true, unique: true, index: true },
    userId: { type: String, required: true, index: true },
    tokenHash: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    revokedAt: { type: Date, default: null },
    replacedBy: { type: String, default: null },
    userAgent: { type: String, default: null },
    ip: { type: String, default: null },
    deviceId: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

refreshTokenSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const RefreshToken =
  mongoose.models.RefreshToken || mongoose.model("RefreshToken", refreshTokenSchema);

export default RefreshToken;
