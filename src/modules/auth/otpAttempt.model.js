import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Per-phone OTP attempt counter. After 5 failed verify-otp attempts within the
 * lockout window the user is blocked for 15 minutes. Rows expire automatically
 * via a TTL index, so we never accumulate stale lockouts.
 */
const otpAttemptSchema = new Schema(
  {
    phone: { type: String, required: true, unique: true, index: true },
    failedCount: { type: Number, default: 0 },
    lastFailedAt: { type: Date, default: null },
    lockedUntil: { type: Date, default: null },
    expiresAt: { type: Date, required: true },
  },
  { timestamps: true, versionKey: false },
);

otpAttemptSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

const OtpAttempt =
  mongoose.models.OtpAttempt || mongoose.model("OtpAttempt", otpAttemptSchema);

export default OtpAttempt;
