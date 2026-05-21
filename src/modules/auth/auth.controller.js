import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created, noContent } from "../../utils/ApiResponse.js";
import * as authService from "./auth.service.js";

const meta = (req) => ({
  userAgent: req.get("user-agent"),
  ip: req.ip,
  deviceId: req.client?.deviceId,
});

export const sendOtp = asyncHandler(async (req, res) => {
  const data = await authService.sendOtp(req.body);
  return created(res, data);
});

export const verifyOtp = asyncHandler(async (req, res) => {
  const data = await authService.verifyOtp(req.body, meta(req));
  return ok(res, data);
});

export const refresh = asyncHandler(async (req, res) => {
  const data = await authService.rotateRefresh(req.body, meta(req));
  return ok(res, data);
});

export const logout = asyncHandler(async (req, res) => {
  await authService.logout({ userId: req.user.id, refreshToken: req.body.refreshToken });
  return noContent(res);
});

export const me = asyncHandler(async (req, res) => {
  const data = await authService.getMe(req.user.id);
  return ok(res, data);
});
