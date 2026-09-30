import argon2 from "argon2";
import env from "../../config/env.js";
import logger from "../../config/logger.js";
import ApiError from "../../utils/ApiError.js";
import { hashToken, issueTokenPair, verifyToken } from "../../utils/jwt.js";
import { normalizeEmail, maskEmail } from "../../utils/email.js";
import User from "../user/user.model.js";
import RefreshToken from "./refreshToken.model.js";
import * as emailOtp from "../../services/emailOtp.service.js";
import { sendMail } from "../../services/mail.service.js";
import { passwordChanged, welcome } from "../../services/emailTemplates.js";

/**
 * Customer authentication.
 *
 * Two ways in, one identity (the email address):
 *   - email + password (`/auth/login`), for accounts that have set one;
 *   - a one-time code mailed to the address (`/auth/email/*`), which is also
 *     how an address is verified at signup and how a forgotten password is
 *     replaced.
 * A password is only ever stored after the address was proven by a code, so a
 * password can never be attached to an address its owner does not control.
 * There is no SMS path; the mobile number is a delivery detail, not a factor.
 */

// argon2id, the library default. Same parameters the admin panel uses.
const hashPassword = (plain) => argon2.hash(plain, { type: argon2.argon2id });

// Hash of a throwaway string, computed once. Verifying against it when the
// account doesn't exist keeps the response time of "no such account" close to
// "wrong password", so timing doesn't reveal which one happened.
let dummyHashPromise = null;
const dummyHash = () => (dummyHashPromise ??= hashPassword("carnet-timing-equaliser"));

const persistRefresh = async ({ jti, userId, token, expiresInSec, meta = {} }) =>
  RefreshToken.create({
    jti,
    userId,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + expiresInSec * 1000),
    userAgent: meta.userAgent ?? null,
    ip: meta.ip ?? null,
    deviceId: meta.deviceId ?? null,
  });

const issueSession = async (user, requestMeta) => {
  const tokens = await issueTokenPair(user._id, { email: user.email, roles: user.roles });
  await persistRefresh({
    jti: tokens.refreshJti,
    userId: user._id,
    token: tokens.refreshToken,
    expiresInSec: tokens.refreshExpiresIn,
    meta: requestMeta,
  });
  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    accessExpiresIn: tokens.accessExpiresIn,
    refreshExpiresIn: tokens.refreshExpiresIn,
  };
};

/**
 * Step 1 of both signup and login: mint a code and mail it.
 *
 * The existence checks happen here rather than at verify time so the user finds
 * out they typed the wrong flow (signing up on an existing address, or signing
 * in to an address with no account) before waiting on an email.
 */
export const requestEmailOtp = async ({ email, purpose, profile, password }) => {
  const addr = normalizeEmail(email);
  const existing = await User.findByEmail(addr);

  if (purpose === "signup") {
    if (existing) {
      throw ApiError.conflict("EMAIL_IN_USE", "This email already has an account. Sign in instead.", {
        field: "email",
      });
    }
    if (profile?.phone) {
      const phoneOwner = await User.findByPhone(profile.phone);
      if (phoneOwner) {
        throw ApiError.conflict("PHONE_IN_USE", "This mobile number is already linked to another account.", {
          field: "phone",
        });
      }
    }
  } else if (!existing) {
    throw ApiError.notFound("ACCOUNT_NOT_FOUND", "No account found for this email. Create one to continue.", {
      field: "email",
    });
  }

  // Hashed now, stored on the pending session, and copied onto the account only
  // once the code checks out.
  const passwordHash = purpose === "signup" && password ? await hashPassword(password) : null;
  return emailOtp.requestOtp({ email: addr, purpose, profile, passwordHash });
};

export const resendEmailOtp = async ({ sessionId }) => emailOtp.resendOtp({ sessionId });

/**
 * Step 2: check the code, then either create the account (signup) or open a
 * session on the existing one (login).
 */
export const verifyEmailOtp = async ({ sessionId, email, otp }, requestMeta = {}) => {
  const record = await emailOtp.verifyOtp({ sessionId, email, otp });
  const addr = record.email;

  if (record.purpose === "signup") {
    // Re-check under the unique index rather than trusting the pre-send check —
    // two signups for the same address could have been in flight at once.
    const clash = await User.findByEmail(addr);
    if (clash) {
      throw ApiError.conflict("EMAIL_IN_USE", "This email already has an account. Sign in instead.", {
        field: "email",
      });
    }

    const { name, phone } = record.pendingProfile ?? {};
    let user;
    try {
      user = await User.create({
        email: addr,
        emailVerified: true,
        name: name ?? null,
        phone: phone ?? null,
        passwordHash: record.pendingPasswordHash ?? null,
        passwordSetAt: record.pendingPasswordHash ? new Date() : null,
        // Name and phone are captured on the signup form before the code is
        // sent, so a verified signup already has everything the old
        // profile-setup step used to collect.
        isProfileComplete: Boolean(name),
        lastLoginAt: new Date(),
      });
    } catch (err) {
      if (err?.code === 11000) {
        const field = Object.keys(err.keyPattern ?? {})[0];
        throw ApiError.conflict(
          field === "phone" ? "PHONE_IN_USE" : "EMAIL_IN_USE",
          field === "phone"
            ? "This mobile number is already linked to another account."
            : "This email already has an account. Sign in instead.",
          { field },
        );
      }
      throw err;
    }

    // Best-effort — a welcome mail that fails must not undo a valid signup.
    sendMail({ to: addr, ...welcome({ name }) }).catch(() => {});
    logger.info({ userId: user._id, email: maskEmail(addr) }, "New account created via email OTP.");

    return {
      user: user.toPublicProfile(),
      tokens: await issueSession(user, requestMeta),
      isNewUser: true,
    };
  }

  const user = await User.findByEmail(addr);
  if (!user) throw ApiError.notFound("ACCOUNT_NOT_FOUND", "No account found for this email.");
  if (user.isBlocked) throw ApiError.forbidden("ACCOUNT_BLOCKED", "This account has been suspended.");

  user.emailVerified = true;
  user.lastLoginAt = new Date();
  await user.save();

  return {
    user: user.toPublicProfile(),
    tokens: await issueSession(user, requestMeta),
    isNewUser: false,
  };
};

/**
 * Email + password sign-in.
 *
 * Distinct failures on purpose: "no account" and "no password yet" are both
 * actionable (create an account / use a code or "Forgot password"), and the
 * code-based login already reveals whether an address has an account, so a
 * generic message here would cost usability without hiding anything.
 */
export const loginWithPassword = async ({ email, password }, requestMeta = {}) => {
  const addr = normalizeEmail(email);
  const user = await User.findOne({ email: addr }).select("+passwordHash");

  if (!user) {
    await argon2.verify(await dummyHash(), password).catch(() => false);
    throw ApiError.notFound("ACCOUNT_NOT_FOUND", "No account found for this email. Create one to continue.", {
      field: "email",
    });
  }
  if (!user.passwordHash) {
    throw ApiError.conflict(
      "PASSWORD_NOT_SET",
      "This account signs in with an email code. Sign in with a code, or set a password with Forgot password.",
      { field: "password" },
    );
  }

  const valid = await argon2.verify(user.passwordHash, password).catch(() => false);
  if (!valid) {
    throw ApiError.unauthorized("INVALID_CREDENTIALS", "Incorrect email or password.", { field: "password" });
  }
  if (user.isBlocked) throw ApiError.forbidden("ACCOUNT_BLOCKED", "This account has been suspended.");

  user.lastLoginAt = new Date();
  await user.save();

  return {
    user: user.toPublicProfile(),
    tokens: await issueSession(user, requestMeta),
    isNewUser: false,
  };
};

/** Step 1 of "Forgot password": mail a reset code to an existing account. */
export const requestPasswordReset = async ({ email }) => {
  const addr = normalizeEmail(email);
  const user = await User.findByEmail(addr);
  if (!user) {
    throw ApiError.notFound("ACCOUNT_NOT_FOUND", "No account found for this email. Create one to continue.", {
      field: "email",
    });
  }
  if (user.isBlocked) throw ApiError.forbidden("ACCOUNT_BLOCKED", "This account has been suspended.");
  return emailOtp.requestOtp({ email: addr, purpose: "reset" });
};

/**
 * Step 2: check the reset code, store the new password, sign every other
 * device out, and open a session here — the person just proved they own the
 * address, so making them type the new password again adds nothing.
 */
export const resetPassword = async ({ sessionId, email, otp, newPassword }, requestMeta = {}) => {
  const record = await emailOtp.verifyOtp({ sessionId, email, otp, purposes: ["reset"] });
  const user = await User.findByEmail(record.email);
  if (!user) throw ApiError.notFound("ACCOUNT_NOT_FOUND", "No account found for this email.");
  if (user.isBlocked) throw ApiError.forbidden("ACCOUNT_BLOCKED", "This account has been suspended.");

  user.passwordHash = await hashPassword(newPassword);
  user.passwordSetAt = new Date();
  user.emailVerified = true;
  user.lastLoginAt = new Date();
  await user.save();

  // A reset usually means the old password is compromised or forgotten on a
  // device someone else holds — end every existing session.
  await RefreshToken.updateMany({ userId: user._id, revokedAt: null }, { $set: { revokedAt: new Date() } });

  sendMail({ to: user.email, ...passwordChanged({ name: user.name }) }).catch(() => {});
  logger.info({ userId: user._id, email: maskEmail(user.email) }, "Password reset via email code.");

  return {
    user: user.toPublicProfile(),
    tokens: await issueSession(user, requestMeta),
    isNewUser: false,
  };
};

export const rotateRefresh = async ({ refreshToken: presented }, requestMeta = {}) => {
  const claims = await verifyToken(presented, "refresh");
  const stored = await RefreshToken.findOne({ jti: claims.jti });
  if (!stored || stored.revokedAt) {
    throw ApiError.unauthorized("INVALID_REFRESH", "Refresh token revoked or unknown");
  }
  if (stored.tokenHash !== hashToken(presented)) {
    // Suspected reuse — revoke entire family for this user as a safety net.
    await RefreshToken.updateMany(
      { userId: stored.userId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
    throw ApiError.unauthorized("INVALID_REFRESH", "Refresh token reuse detected");
  }

  const user = await User.findById(stored.userId);
  if (!user || user.isBlocked) {
    throw ApiError.unauthorized("INVALID_REFRESH", "Account unavailable");
  }

  const tokens = await issueTokenPair(user._id, { email: user.email, roles: user.roles });
  stored.revokedAt = new Date();
  stored.replacedBy = tokens.refreshJti;
  await stored.save();

  await persistRefresh({
    jti: tokens.refreshJti,
    userId: user._id,
    token: tokens.refreshToken,
    expiresInSec: tokens.refreshExpiresIn,
    meta: requestMeta,
  });

  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    accessExpiresIn: tokens.accessExpiresIn,
    refreshExpiresIn: tokens.refreshExpiresIn,
  };
};

export const logout = async ({ userId, refreshToken: presented, pushToken }) => {
  if (pushToken) {
    await User.updateOne({ _id: userId }, { $pull: { pushTokens: { token: pushToken } } });
  }
  if (!presented) return;
  try {
    const claims = await verifyToken(presented, "refresh");
    if (claims.sub !== userId) return; // ignore mismatched tokens silently
    await RefreshToken.updateOne(
      { jti: claims.jti, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
  } catch {
    // Tolerate invalid / expired refresh on logout — endpoint is idempotent.
  }
};

export const getMe = async (userId) => {
  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound("USER_NOT_FOUND", "User no longer exists");
  return {
    user: user.toPublicProfile(),
    flags: {
      onboardingCompleted: user.isProfileComplete,
      maintenance: false,
      forceUpdate: false,
    },
  };
};

export { env };
