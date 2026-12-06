import { createHash, randomInt } from "node:crypto";
import env from "../config/env.js";
import logger from "../config/logger.js";
import ApiError from "../utils/ApiError.js";
import { maskEmail, normalizeEmail } from "../utils/email.js";
import EmailOtp from "../modules/auth/emailOtp.model.js";
import { sendMail } from "./mail.service.js";
import { otpLogin, otpSignup } from "./emailTemplates.js";
import {
  isTestAccountEmail,
  touchTestAccount,
  verifyTestAccountCode,
} from "../modules/testMode/testMode.service.js";

/**
 * Email OTP issuing + verification: sign-in codes and signup verification.
 * Customer auth is email-OTP only — there is no password and no SMS path.
 *
 * Test accounts (admin → Test Mode → Test accounts) take the same path with
 * two differences: no email is sent, and the code checked is the fixed one the
 * admin set (stored as an argon2 hash on the Test Mode config), not a
 * generated one. The session document is still created, so the request and
 * response shapes are identical to a normal sign-in.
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
const generateCode = () => {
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
  login: ({ code }) => otpLogin({ code, ttlMinutes: ttlMinutes() }),
};

// Stored as the codeHash of a test-account session. Never a valid sha256 hex
// digest, so it can never match a generated code.
const TEST_ACCOUNT_MARKER = "test-account";

const deliver = async ({ email, code, purpose, name, testAccount = false }) => {
  // A test account types its admin-set code; there is no inbox to send to.
  if (testAccount) return;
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
export const requestOtp = async ({ email, purpose, profile = null }) => {
  const addr = normalizeEmail(email);
  const testAccount = await isTestAccountEmail(addr);

  await EmailOtp.deleteMany({ email: addr, purpose, consumedAt: null });

  const code = testAccount ? null : generateCode();
  const doc = await EmailOtp.create({
    email: addr,
    purpose,
    codeHash: testAccount ? TEST_ACCOUNT_MARKER : hashCode(code, addr),
    testAccount,
    expiresAt: new Date(Date.now() + env.EMAIL_OTP_TTL_SECONDS * 1000),
    pendingProfile: profile ? { name: profile.name, phone: profile.phone } : undefined,
  });

  try {
    await deliver({ email: addr, code, purpose, name: profile?.name, testAccount });
  } catch (err) {
    // Don't leave a live session behind for a code nobody received — the user
    // would burn their attempts guessing at a mail that never arrived.
    await EmailOtp.deleteOne({ _id: doc._id });
    throw err;
  }

  logger.info({ email: maskEmail(addr), purpose, sessionId: doc._id, testAccount }, "Email OTP issued.");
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
  const testAccount = Boolean(doc.testAccount) && (await isTestAccountEmail(doc.email));
  if (elapsed < cooldown && !testAccount) {
    const retryAfter = Math.ceil(cooldown - elapsed);
    throw ApiError.tooMany("OTP_COOLDOWN", `Please wait ${retryAfter}s before requesting another code.`, {
      details: { retryAfter },
    });
  }

  const code = testAccount ? null : generateCode();
  doc.codeHash = testAccount ? TEST_ACCOUNT_MARKER : hashCode(code, doc.email);
  doc.testAccount = testAccount;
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
    testAccount,
  });

  return session(doc);
};

/**
 * Test accounts are exempt from the request/verify rate limiters (a stranger
 * who knows the reviewer address must not be able to lock the reviewer out),
 * and every request starts a fresh session. Without some cap a fixed code
 * could then be guessed without limit, so wrong test-account codes are counted
 * per address here: at most TEST_ACCOUNT_MAX_FAILURES per window. 6 digits at
 * 30 guesses / 15 min is months of guessing on average.
 */
const TEST_ACCOUNT_MAX_FAILURES = 30;
const TEST_ACCOUNT_WINDOW_MS = 15 * 60 * 1000;
const testFailures = new Map(); // email → { count, resetAt }

const testAccountLocked = (addr) => {
  const f = testFailures.get(addr);
  if (!f) return null;
  if (f.resetAt <= Date.now()) {
    testFailures.delete(addr);
    return null;
  }
  return f.count >= TEST_ACCOUNT_MAX_FAILURES ? new Date(f.resetAt) : null;
};

const recordTestFailure = (addr) => {
  const now = Date.now();
  const f = testFailures.get(addr);
  if (!f || f.resetAt <= now) testFailures.set(addr, { count: 1, resetAt: now + TEST_ACCOUNT_WINDOW_MS });
  else f.count += 1;
  if (testFailures.size > 5000) testFailures.clear();
};

/** Tests only. */
export const __resetTestAccountFailures = () => testFailures.clear();

/**
 * Check a code. Returns the session document on success so the caller can read
 * `purpose` and `pendingProfile`; throws ApiError on every failure path.
 */
export const verifyOtp = async ({ sessionId, email, otp, purposes = ["login", "signup"] }) => {
  const addr = normalizeEmail(email);
  const doc = await EmailOtp.findById(sessionId);

  // `purposes` stops a code from being spent on the wrong flow.
  if (!doc || doc.consumedAt || doc.email !== addr || !purposes.includes(doc.purpose)) {
    throw ApiError.badRequest("INVALID_OTP", "This code is no longer valid. Request a new one.", {
      field: "otp",
    });
  }

  const now = new Date();
  if (doc.expiresAt <= now) {
    throw ApiError.badRequest("INVALID_OTP", "This code has expired. Request a new one.", { field: "otp" });
  }

  if (doc.testAccount) {
    // Disabled (or deleted) by the admin after the code was requested: the
    // fixed code no longer opens anything.
    if (!(await isTestAccountEmail(addr))) {
      throw ApiError.badRequest("INVALID_OTP", "This code is no longer valid. Request a new one.", {
        field: "otp",
      });
    }
    const lockedUntil = testAccountLocked(addr);
    if (lockedUntil) {
      throw ApiError.tooMany("MAX_ATTEMPTS_EXCEEDED", "Too many wrong codes. Try again later.", {
        details: { lockoutUntil: lockedUntil.toISOString() },
      });
    }
    if (!(await verifyTestAccountCode(addr, otp))) {
      recordTestFailure(addr);
      throw ApiError.badRequest("INVALID_OTP", "The code you entered is incorrect.", { field: "otp" });
    }
    testFailures.delete(addr);
  } else {
    if (doc.lockedUntil && doc.lockedUntil > now) {
      throw ApiError.tooMany("MAX_ATTEMPTS_EXCEEDED", "Too many wrong codes. Try again later.", {
        details: { lockoutUntil: doc.lockedUntil.toISOString() },
      });
    }

    if (hashCode(otp, addr) !== doc.codeHash) {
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
          // Push the TTL out past the lock, or the document would expire and
          // take the lockout with it — letting the attacker resume immediately.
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

  if (consumed.testAccount) await touchTestAccount(addr);
  return consumed;
};
