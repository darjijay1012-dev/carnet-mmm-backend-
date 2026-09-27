import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, noContent } from "../admin.response.js";
import * as svc from "./auth.service.js";

const meta = (req) => ({
  userAgent: req.get("user-agent"),
  ip: req.ip,
  deviceId: req.client?.deviceId,
});

export const login = asyncHandler(async (req, res) => ok(res, await svc.login(req.body, meta(req))));

export const refresh = asyncHandler(async (req, res) =>
  ok(res, await svc.refresh(req.body, meta(req))),
);

export const logout = asyncHandler(async (req, res) => {
  await svc.logout({ adminId: req.admin.id, refreshToken: req.body?.refreshToken });
  return noContent(res);
});

export const me = asyncHandler(async (req, res) => ok(res, await svc.me(req.admin.id)));

export const forgotPassword = asyncHandler(async (req, res) =>
  ok(res, await svc.forgotPassword(req.body)),
);

export const resetPassword = asyncHandler(async (req, res) =>
  ok(res, await svc.resetPassword(req.body)),
);

export const otpRequest = asyncHandler(async (_req, res) => ok(res, await svc.requestOtp()));

export const otpVerify = asyncHandler(async (_req, res) => ok(res, await svc.verifyOtp()));

export const changePassword = asyncHandler(async (req, res) =>
  ok(res, await svc.changePassword(req.admin.id, req.body, req.body.refreshToken)),
);
