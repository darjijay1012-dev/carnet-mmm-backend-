import env from "../../config/env.js";
import logger from "../../config/logger.js";
import ApiError from "../../utils/ApiError.js";
import { hashToken, issueTokenPair, verifyToken } from "../../utils/jwt.js";
import { normalizeEmail, maskEmail } from "../../utils/email.js";
import User from "../user/user.model.js";
import RefreshToken from "./refreshToken.model.js";
import * as emailOtp from "../../services/emailOtp.service.js";
import { sendMail } from "../../services/mail.service.js";
import { welcome } from "../../services/emailTemplates.js";
import { isTestAccountEmail, provisionTestAccountUser } from "../testMode/testMode.service.js";

/**
 * Customer authentication — email OTP only.
 *
 * One identity (the email address), one way in: a one-time code mailed to the
 * address (`/auth/email/*`), which is also how an address is verified at
 * signup. There is no password and no SMS path; the mobile number is a
 * delivery detail, not a factor. (Accounts created while passwords existed
 * keep their stored hash, but nothing reads it any more.)
 *
 * Admin-managed test accounts (Test Mode → Test accounts) use the same two
 * endpoints with a fixed, admin-set code and no email; a test account that has
 * no customer account yet gets one on its first sign-in.
 */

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
export const requestEmailOtp = async ({ email, purpose, profile }) => {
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
  } else if (!existing && !(await isTestAccountEmail(addr))) {
    // A test account may sign in before its customer account exists: it is
    // created when the code checks out.
    throw ApiError.notFound("ACCOUNT_NOT_FOUND", "No account found for this email. Create one to continue.", {
      field: "email",
    });
  }

  return emailOtp.requestOtp({ email: addr, purpose, profile });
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
    // A test account has no real inbox, so it gets none.
    if (!record.testAccount) sendMail({ to: addr, ...welcome({ name }) }).catch(() => {});
    logger.info({ userId: user._id, email: maskEmail(addr) }, "New account created via email OTP.");

    return {
      user: user.toPublicProfile(),
      tokens: await issueSession(user, requestMeta),
      isNewUser: true,
    };
  }

  let user = await User.findByEmail(addr);
  let isNewUser = false;
  if (!user && record.testAccount) {
    ({ user, created: isNewUser } = await provisionTestAccountUser(addr));
  }
  if (!user) throw ApiError.notFound("ACCOUNT_NOT_FOUND", "No account found for this email.");
  if (user.isBlocked) throw ApiError.forbidden("ACCOUNT_BLOCKED", "This account has been suspended.");

  user.emailVerified = true;
  user.lastLoginAt = new Date();
  await user.save();

  return {
    user: user.toPublicProfile(),
    tokens: await issueSession(user, requestMeta),
    isNewUser,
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
