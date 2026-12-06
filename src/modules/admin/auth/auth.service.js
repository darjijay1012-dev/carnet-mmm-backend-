import argon2 from "argon2";
import crypto from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { hashToken, issueTokenPair, verifyToken } from "../../../utils/jwt.js";
import AdminUser from "../models/adminUser.model.js";
import RefreshToken from "../../auth/refreshToken.model.js";
import mongoose from "mongoose";
import env from "../../../config/env.js";
import logger from "../../../config/logger.js";
import { sendMail } from "../../../services/mail.service.js";
import { adminPasswordReset } from "../../../services/emailTemplates.js";
import { effectivePermissions } from "../admin.permissions.js";

const ADMIN_CLAIM = { kind: "admin" };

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

const adminPublic = (admin) => ({
  id: admin._id ?? admin.id,
  name: admin.name,
  email: admin.email,
  initials:
    (admin.name ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join("") || "?",
  role: admin.role,
  permissions: effectivePermissions(admin),
  avatarUrl: admin.avatarUrl ?? null,
  // Still on a password someone else chose (initial or reset by a Super Admin).
  mustChangePassword: !admin.passwordSetAt,
});

export const login = async ({ email, password, rememberMe }, meta = {}) => {
  const admin = await AdminUser.findActiveByEmail(email);
  if (!admin) throw ApiError.unauthorized("INVALID_CREDENTIALS", "Invalid email or password");
  if (!admin.active) throw ApiError.forbidden("ACCOUNT_DISABLED", "Account is disabled");

  const okPw = await argon2.verify(admin.passwordHash, password).catch(() => false);
  if (!okPw) throw ApiError.unauthorized("INVALID_CREDENTIALS", "Invalid email or password");

  admin.lastLoginAt = new Date();
  admin.lastActiveAt = new Date();
  await admin.save();

  // An admin session lasts ADMIN_SESSION_TTL (2 days) from sign-in. The panel
  // refreshes the short access token in the background throughout, so the
  // admin is not asked to log in again until the session itself ends.
  const tokens = await issueTokenPair(
    admin._id,
    { ...ADMIN_CLAIM, role: admin.role, email: admin.email },
    { refreshTtlSec: env.ADMIN_SESSION_TTL },
  );

  await persistRefresh({
    jti: tokens.refreshJti,
    userId: admin._id,
    token: tokens.refreshToken,
    expiresInSec: tokens.refreshExpiresIn,
    meta,
  });

  return {
    user: adminPublic(admin),
    tokens: {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accessExpiresIn: tokens.accessExpiresIn,
      refreshExpiresIn: tokens.refreshExpiresIn,
    },
    rememberMe: Boolean(rememberMe),
  };
};

export const refresh = async ({ refreshToken: presented }, meta = {}) => {
  const claims = await verifyToken(presented, "refresh");
  const stored = await RefreshToken.findOne({ jti: claims.jti });
  if (!stored || stored.revokedAt) {
    throw ApiError.unauthorized("INVALID_REFRESH", "Refresh token revoked or unknown");
  }
  if (stored.tokenHash !== hashToken(presented)) {
    await RefreshToken.updateMany(
      { userId: stored.userId, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
    throw ApiError.unauthorized("INVALID_REFRESH", "Refresh token reuse detected");
  }

  const admin = await AdminUser.findById(stored.userId);
  if (!admin || admin.deletedAt || !admin.active) {
    throw ApiError.unauthorized("INVALID_REFRESH", "Admin no longer available");
  }

  // Rotation keeps the session's original deadline: refreshing must not turn
  // a 2-day session into one that never ends.
  const remainingSec = Math.floor((new Date(stored.expiresAt).getTime() - Date.now()) / 1000);
  if (remainingSec <= 0) {
    throw ApiError.unauthorized("SESSION_EXPIRED", "Session expired, please sign in again");
  }

  const tokens = await issueTokenPair(
    admin._id,
    { ...ADMIN_CLAIM, role: admin.role, email: admin.email },
    { refreshTtlSec: remainingSec },
  );

  stored.revokedAt = new Date();
  stored.replacedBy = tokens.refreshJti;
  await stored.save();

  await persistRefresh({
    jti: tokens.refreshJti,
    userId: admin._id,
    token: tokens.refreshToken,
    expiresInSec: tokens.refreshExpiresIn,
    meta,
  });

  return {
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
    accessExpiresIn: tokens.accessExpiresIn,
    refreshExpiresIn: tokens.refreshExpiresIn,
  };
};

export const logout = async ({ adminId, refreshToken: presented }) => {
  if (!presented) return;
  try {
    const claims = await verifyToken(presented, "refresh");
    if (claims.sub !== adminId) return;
    await RefreshToken.updateOne(
      { jti: claims.jti, revokedAt: null },
      { $set: { revokedAt: new Date() } },
    );
  } catch {
    // tolerate
  }
};

export const me = async (adminId) => {
  const admin = await AdminUser.findById(adminId);
  if (!admin) throw ApiError.notFound("NOT_FOUND", "Admin not found");
  return adminPublic(admin);
};

export const forgotPassword = async ({ email }) => {
  const admin = await AdminUser.findOne({ email: email.toLowerCase(), deletedAt: null });
  // Do not reveal existence — always return success
  if (!admin) return { resetTokenSent: true };
  const token = crypto.randomBytes(24).toString("hex");
  admin.passwordResetToken = hashToken(token);
  admin.passwordResetExpiresAt = new Date(Date.now() + 30 * 60 * 1000);
  await admin.save();
  const link = `${env.ADMIN_APP_URL.replace(/\/+$/, "")}/reset-password?token=${token}`;
  const res = await sendMail({ to: admin.email, ...adminPasswordReset({ name: admin.name, link, minutes: 30 }) });
  if (!res.sent) logger.warn({ adminId: admin._id }, "admin password reset email not sent");
  // Same answer whether or not the address exists, so this can't be used to
  // discover which emails are admins.
  return { resetTokenSent: true, ...(process.env.NODE_ENV !== "production" ? { devToken: token } : {}) };
};

export const resetPassword = async ({ token, newPassword }) => {
  const tokenHash = hashToken(token);
  const admin = await AdminUser.findOne({
    passwordResetToken: tokenHash,
    passwordResetExpiresAt: mongoose.trusted({ $gt: new Date() }),
    deletedAt: null,
  }).select("+passwordResetToken +passwordResetExpiresAt");
  if (!admin) throw ApiError.gone("EXPIRED", "Reset link is invalid or expired");
  admin.passwordHash = await argon2.hash(newPassword);
  admin.passwordResetToken = null;
  admin.passwordResetExpiresAt = null;
  admin.passwordSetAt = new Date();
  await admin.save();
  // A reset means the old password may be known to someone else.
  await RefreshToken.updateMany({ userId: admin._id, revokedAt: null }, { $set: { revokedAt: new Date() } });
  return { passwordChanged: true, email: admin.email };
};

/** Logged-in admin changes their own password. Other sessions are signed out. */
export const changePassword = async (adminId, { currentPassword, newPassword }, currentRefreshToken) => {
  const admin = await AdminUser.findOne({ _id: adminId, deletedAt: null }).select("+passwordHash");
  if (!admin) throw ApiError.notFound("NOT_FOUND", "Admin not found");
  const okPw = await argon2.verify(admin.passwordHash, currentPassword).catch(() => false);
  if (!okPw) throw ApiError.badRequest("INVALID_PASSWORD", "Current password is incorrect", { field: "currentPassword" });
  if (currentPassword === newPassword) {
    throw ApiError.badRequest("SAME_PASSWORD", "Choose a password different from the current one", { field: "newPassword" });
  }
  admin.passwordHash = await argon2.hash(newPassword);
  admin.passwordSetAt = new Date();
  await admin.save();
  let keepJti = null;
  if (currentRefreshToken) {
    try {
      keepJti = (await verifyToken(currentRefreshToken, "refresh")).jti;
    } catch {}
  }
  await RefreshToken.updateMany(
    { userId: admin._id, revokedAt: null, ...(keepJti ? { jti: mongoose.trusted({ $ne: keepJti }) } : {}) },
    { $set: { revokedAt: new Date() } },
  );
  return { passwordChanged: true };
};

export const requestOtp = async () => {
  // Stub for a future second factor on admin login. Admin auth is password-based
  // (argon2) and deliberately separate from the customer email-OTP flow — a
  // shared code path would let a customer session reach admin endpoints.
  throw ApiError.badRequest("NOT_IMPLEMENTED", "OTP login not yet enabled for admin");
};

export const verifyOtp = async () => {
  throw ApiError.badRequest("NOT_IMPLEMENTED", "OTP login not yet enabled for admin");
};

export { adminPublic };
