import env from "../../config/env.js";
import ApiError from "../../utils/ApiError.js";
import { hashToken, issueTokenPair, verifyToken } from "../../utils/jwt.js";
import { maskPhone } from "../../utils/phone.js";
import { startVerification, checkVerification } from "../../services/twilio.service.js";
import User from "../user/user.model.js";
import RefreshToken from "./refreshToken.model.js";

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

export const sendOtp = async ({ phone }) => {
  const v = await startVerification(phone);
  return {
    sessionId: v.sid,
    expiresIn: 300,
    channel: v.channel,
    maskedPhone: maskPhone(phone),
    ...(v.dev ? { devNotice: "DEV: use OTP 123456" } : {}),
  };
};

export const verifyOtp = async ({ phone, otp }, requestMeta = {}) => {
  const result = await checkVerification(phone, otp);
  if (!result.approved) {
    throw ApiError.badRequest("INVALID_OTP", "The OTP you entered is incorrect", { field: "otp" });
  }

  let user = await User.findByPhone(phone);
  if (!user) {
    user = await User.create({ phone, phoneVerified: true });
  } else if (!user.phoneVerified) {
    user.phoneVerified = true;
  }
  user.lastLoginAt = new Date();
  await user.save();

  const tokens = await issueTokenPair(user._id, { phone: user.phone, roles: user.roles });
  await persistRefresh({
    jti: tokens.refreshJti,
    userId: user._id,
    token: tokens.refreshToken,
    expiresInSec: tokens.refreshExpiresIn,
    meta: requestMeta,
  });

  return {
    user: user.toPublicProfile(),
    tokens: {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accessExpiresIn: tokens.accessExpiresIn,
      refreshExpiresIn: tokens.refreshExpiresIn,
    },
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

  const tokens = await issueTokenPair(user._id, { phone: user.phone, roles: user.roles });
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

export const logout = async ({ userId, refreshToken: presented }) => {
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
