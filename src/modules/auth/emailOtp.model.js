import mongoose from "mongoose";
import { newSessionId } from "../../utils/ids.js";

const { Schema } = mongoose;

/**
 * One in-flight email verification. Replaces the old phone-based OtpAttempt
 * model, and folds the attempt counter into the same document so a verify is a
 * single indexed lookup.
 *
 * Two decisions worth stating outright:
 *
 *   1. The document `_id` IS the `sessionId` handed to the client. An OTP can
 *      therefore only be spent against the session that produced it — echoing a
 *      valid code at a different session id finds nothing.
 *   2. Only a hash of the code is stored. The previous flow never held codes at
 *      all (MSG91 owned them); now that we generate them, a plaintext column
 *      would turn any database read into account takeover.
 */
const emailOtpSchema = new Schema(
  {
    _id: { type: String, default: newSessionId },
    email: { type: String, required: true, lowercase: true, trim: true, index: true },
    // login  – sign in by code
    // signup – verify the address before the account is created
    // reset  – prove ownership of the address before replacing the password
    purpose: { type: String, enum: ["login", "signup", "reset"], required: true },
    codeHash: { type: String, required: true },
    attempts: { type: Number, default: 0 },
    lockedUntil: { type: Date, default: null },
    lastSentAt: { type: Date, default: () => new Date() },
    sendCount: { type: Number, default: 1 },
    consumedAt: { type: Date, default: null },
    // Captured when a signup OTP is requested, so the account can be created the
    // moment the code checks out. Without it signup would need a second
    // "complete your profile" round-trip after verification.
    pendingProfile: {
      name: { type: String, default: null },
      phone: { type: String, default: null },
    },
    // argon2 hash of the password chosen on the signup form, held until the
    // address is verified. Never the plaintext: the document outlives the
    // request and a database read must not reveal what the user typed.
    pendingPasswordHash: { type: String, default: null },
    // TTL index — Mongo drops the document once the code expires, so there is no
    // cleanup job and an expired session can never be verified.
    expiresAt: { type: Date, required: true, index: { expires: 0 } },
  },
  { timestamps: true, versionKey: false },
);

// Used to invalidate prior unconsumed sessions when a fresh code is requested.
emailOtpSchema.index({ email: 1, purpose: 1, consumedAt: 1 });

const EmailOtp = mongoose.models.EmailOtp || mongoose.model("EmailOtp", emailOtpSchema);
export default EmailOtp;
