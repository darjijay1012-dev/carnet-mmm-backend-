import { createHash, randomInt } from "node:crypto";
import env from "../config/env.js";
import logger from "../config/logger.js";
import ApiError from "../utils/ApiError.js";
import { maskEmail, normalizeEmail } from "../utils/email.js";
import EmailOtp from "../modules/auth/emailOtp.model.js";
import { sendMail } from "./mail.service.js";
import { otpLogin, otpPasswordReset, otpSignup } from "./emailTemplates.js";
import { isReviewerEmail } from "./reviewerAccount.service.js";

/**
 * Email OTP issuing + verification: sign-in codes, signup verification and
 * password-reset codes. There is no SMS path.
 *
 * Everything above this file (auth.service.js) depends on the three exported
 * functions only, so swapping Gmail SMTP for a transactional provider later is
 * a change inside mail.service.js and nothing else.
 */

/**
 * Codes come from crypto.randomInt, never Math.random. Math.random is a
 * predictable PRNG: an attacker who observes a couple of codes can derive the
 * generator state and compute the next one, which would let them log in as
 * anyone whose address they know.
 */
const generateCode = (email) => {
  // Play review account: fixed code, see reviewerAccount.service.js.
  if (isReviewerEmail(email)) return env.REVIEWER_OTP;
  const len = env.EMAIL_OTP_LENGTH;
  const min = 10 ** (len - 1);
  const max = 10 ** len;
  return String(randomInt(min, max));
};

// Salted with the email so two users who happen to get the same code do not
// share a hash, and so a stolen hash cannot be replayed against another address.
const hashCode = (code, email) =>
  createHash("sha256").update(`${code}:${normalizeEmail(email)}`).digest("hex");

const ttlMinutes = () => Math.max(1, Math.round(env.EMAIL_OTP_TTL_SECONDS / 60));

const TEMPLATES = {
  signup: ({ code, name }) => otpSignup({ code, ttlMinutes: ttlMinutes(), name }),
  reset: ({ code }) => otpPasswordReset({ code, ttlMinutes: ttlMinutes() }),
  login: ({ code }) => otpLogin({ code, ttlMinutes: ttlMinutes() }),
};

const deliver = async ({ email, code, purpose, name }) => {
  // The reviewer types the fixed code; there is no inbox to send it to.
  if (isReviewerEmail(email)) return;
  const tpl = (TEMPLATES[purpose] ?? TEMPLATES.login)({ code, name });
  // critical: a failure here must reach the client, not be logged and forgotten.
  await sendMail({ to: email, ...tpl, critical: true });
};

const session = (doc) => ({
  sessionId: doc._id,
  purpose: doc.purpose,
  expiresIn: Math.max(0, Math.round((doc.expiresAt - Date.now()) / 1000)),
  maskedEmail: maskEmail(doc.email),
  resendAfter: env.EMAIL_OTP_RESEND_COOLDOWN_SECONDS,
});

/**
 * Issue a code for `email`. Any earlier unconsumed session for the same
 * (email, purpose) is dropped first, so only the newest code ever works —
 * otherwise a user who taps "resend" twice would have two live codes and the
 * attempt counter would be split across them.
 */
export const requestOtp = async ({ email, purpose, profile = null, passwordHash = null }) => {
  const addr = normalizeEmail(email);

  await EmailOtp.deleteMany({ email: addr, purpose, consumedAt: null });

  const code = generateCode(addr);
  const doc = await EmailOtp.create({
    email: addr,
    purpose,
    codeHash: hashCode(code, addr),
    expiresAt: new Date(Date.now() + env.EMAIL_OTP_TTL_SECONDS * 1000),
    pendingProfile: profile ? { name: profile.name, phone: profile.phone } : undefined,
    pendingPasswordHash: passwordHash,
  });

  try {
    await deliver({ email: addr, code, purpose, name: profile?.name });
  } catch (err) {
    // Don't leave a live session behind for a code nobody received — the user
    // would burn their attempts guessing at a mail that never arrived.
    await EmailOtp.deleteOne({ _id: doc._id });
    throw err;
  }

  logger.info({ email: maskEmail(addr), purpose, sessionId: doc._id }, "Email OTP issued.");
  return session(doc);
};

/**
 * Re-send the code for an existing session. Issues a NEW code rather than
 * re-sending the old one: we only keep the hash, so the original is
 * unrecoverable by design.
 */
export const resendOtp = async ({ sessionId }) => {
  const doc = await EmailOtp.findById(sessionId);
  if (!doc || doc.consumedAt) {
    throw ApiError.badRequest("INVALID_SESSION", "This verification session has expired. Start again.");
  }

  const now = Date.now();
  const elapsed = (now - doc.lastSentAt.getTime()) / 1000;
  const cooldown = env.EMAIL_OTP_RESEND_COOLDOWN_SECONDS;
  if (elapsed < cooldown && !isReviewerEmail(doc.email)) {
    const retryAfter = Math.ceil(cooldown - elapsed);
    throw ApiError.tooMany("OTP_COOLDOWN", `Please wait ${retryAfter}s before requesting another code.`, {
      details: { retryAfter },
    });
  }

  const code = generateCode(doc.email);
  doc.codeHash = hashCode(code, doc.email);
  doc.expiresAt = new Date(now + env.EMAIL_OTP_TTL_SECONDS * 1000);
  doc.lastSentAt = new Date(now);
  doc.sendCount += 1;
  // A resend is a fresh start for the guess budget, but not for an active
  // lockout — otherwise the lockout would be trivially bypassed by resending.
  doc.attempts = 0;
  await doc.save();

  await deliver({
    email: doc.email,
    code,
    purpose: doc.purpose,
    name: doc.pendingProfile?.name,
  });

  return session(doc);
};

/**
 * Check a code. Returns the session document on success so the caller can read
 * `purpose` and `pendingProfile`; throws ApiError on every failure path.
 */
export const verifyOtp = async ({ sessionId, email, otp, purposes = ["login", "signup"] }) => {
  const addr = normalizeEmail(email);
  const doc = await EmailOtp.findById(sessionId);

  // `purposes` stops a code from being spent on the wrong flow — a password
  // reset code must never open a plain session through verify-otp, and a
  // sign-in code must never be accepted as proof for a password change.
  if (!doc || doc.consumedAt || doc.email !== addr || !purposes.includes(doc.purpose)) {
    throw ApiError.badRequest("INVALID_OTP", "This code is no longer valid. Request a new one.", {
      field: "otp",
    });
  }

  const now = new Date();
  // The reviewer code is public, so a lockout would only let strangers lock the
  // reviewer out mid-review; wrong codes still fail, they just never lock.
  const reviewer = isReviewerEmail(addr);
  if (!reviewer && doc.lockedUntil && doc.lockedUntil > now) {
    throw ApiError.tooMany("MAX_ATTEMPTS_EXCEEDED", "Too many wrong codes. Try again later.", {
      details: { lockoutUntil: doc.lockedUntil.toISOString() },
    });
  }
  if (doc.expiresAt <= now) {
    throw ApiError.badRequest("INVALID_OTP", "This code has expired. Request a new one.", { field: "otp" });
  }

  if (hashCode(otp, addr) !== doc.codeHash) {
    if (reviewer) {
      throw ApiError.badRequest("INVALID_OTP", "The code you entered is incorrect.", { field: "otp" });
    }
    // Atomic increment: two concurrent wrong guesses under read-modify-save
    // would lose an update and hand the attacker a free extra try.
    const updated = await EmailOtp.findOneAndUpdate(
      { _id: doc._id },
      { $inc: { attempts: 1 } },
      { new: true },
    );

    if (updated.attempts >= env.EMAIL_OTP_MAX_ATTEMPTS && !updated.lockedUntil) {
      const lockedUntil = new Date(now.getTime() + env.EMAIL_OTP_LOCKOUT_MINUTES * 60 * 1000);
      await EmailOtp.updateOne(
        { _id: doc._id },
        // Push the TTL out past the lock, or the document would expire and take
        // the lockout with it — letting the attacker resume immediately.
        { $set: { lockedUntil, expiresAt: new Date(lockedUntil.getTime() + 60 * 1000) } },
      );
      updated.lockedUntil = lockedUntil;
    }

    if (updated.lockedUntil) {
      throw ApiError.tooMany("MAX_ATTEMPTS_EXCEEDED", "Too many wrong codes. Try again later.", {
        details: { lockoutUntil: updated.lockedUntil.toISOString() },
      });
    }
    throw ApiError.badRequest("INVALID_OTP", "The code you entered is incorrect.", {
      field: "otp",
      details: { attemptsRemaining: env.EMAIL_OTP_MAX_ATTEMPTS - updated.attempts },
    });
  }

  // Single-use: mark consumed before the caller creates a session, so a replay
  // racing the first request finds it already spent.
  const consumed = await EmailOtp.findOneAndUpdate(
    { _id: doc._id, consumedAt: null },
    { $set: { consumedAt: now } },
    { new: true },
  );
  if (!consumed) {
    throw ApiError.badRequest("INVALID_OTP", "This code has already been used.", { field: "otp" });
  }

  return consumed;
};
