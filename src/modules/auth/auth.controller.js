import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created, noContent } from "../../utils/ApiResponse.js";
import * as authService from "./auth.service.js";

const meta = (req) => ({
  userAgent: req.get("user-agent"),
  ip: req.ip,
  deviceId: req.client?.deviceId,
});

export const requestEmailOtp = asyncHandler(async (req, res) => {
  const data = await authService.requestEmailOtp(req.body);
  return created(res, data);
});

export const resendEmailOtp = asyncHandler(async (req, res) => {
  const data = await authService.resendEmailOtp(req.body);
  return created(res, data);
});

export const verifyEmailOtp = asyncHandler(async (req, res) => {
  const data = await authService.verifyEmailOtp(req.body, meta(req));
  return ok(res, data);
});

export const login = asyncHandler(async (req, res) => {
  const data = await authService.loginWithPassword(req.body, meta(req));
  return ok(res, data);
});

export const forgotPassword = asyncHandler(async (req, res) => {
  const data = await authService.requestPasswordReset(req.body);
  return created(res, data);
});

export const resetPassword = asyncHandler(async (req, res) => {
  const data = await authService.resetPassword(req.body, meta(req));
  return ok(res, data);
});

export const refresh = asyncHandler(async (req, res) => {
  const data = await authService.rotateRefresh(req.body, meta(req));
  return ok(res, data);
});

export const logout = asyncHandler(async (req, res) => {
  await authService.logout({
    userId: req.user.id,
    refreshToken: req.body.refreshToken,
    pushToken: req.body.pushToken,
  });
  return noContent(res);
});

export const me = asyncHandler(async (req, res) => {
  const data = await authService.getMe(req.user.id);
  return ok(res, data);
});
