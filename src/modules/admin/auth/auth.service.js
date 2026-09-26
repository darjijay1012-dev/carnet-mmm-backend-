import argon2 from "argon2";
import crypto from "node:crypto";
import ApiError from "../../../utils/ApiError.js";
import { hashToken, issueTokenPair, verifyToken } from "../../../utils/jwt.js";
import AdminUser from "../models/adminUser.model.js";
import RefreshToken from "../../auth/refreshToken.model.js";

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
  permissions: admin.role === "Super Admin" ? ["*"] : admin.permissions,
  avatarUrl: admin.avatarUrl ?? null,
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

  const tokens = await issueTokenPair(admin._id, {
    ...ADMIN_CLAIM,
    role: admin.role,
    email: admin.email,
  });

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

  const tokens = await issueTokenPair(admin._id, {
    ...ADMIN_CLAIM,
    role: admin.role,
    email: admin.email,
  });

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
  // TODO: dispatch email via mail.service; token is delivered out-of-band.
  return { resetTokenSent: true, ...(process.env.NODE_ENV !== "production" ? { devToken: token } : {}) };
};

export const resetPassword = async ({ token, newPassword }) => {
  const tokenHash = hashToken(token);
  const admin = await AdminUser.findOne({
    passwordResetToken: tokenHash,
    passwordResetExpiresAt: { $gt: new Date() },
    deletedAt: null,
  }).select("+passwordResetToken +passwordResetExpiresAt");
  if (!admin) throw ApiError.gone("EXPIRED", "Reset link is invalid or expired");
  admin.passwordHash = await argon2.hash(newPassword);
  admin.passwordResetToken = null;
  admin.passwordResetExpiresAt = null;
  await admin.save();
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
