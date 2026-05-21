import asyncHandler from "../../utils/asyncHandler.js";
import { ok, noContent } from "../../utils/ApiResponse.js";
import * as svc from "./user.service.js";

export const getMe = asyncHandler(async (req, res) => {
  return ok(res, await svc.getProfile(req.user.id));
});

export const setupMe = asyncHandler(async (req, res) => {
  return ok(res, await svc.setupProfile(req.user.id, req.body));
});

export const updateMe = asyncHandler(async (req, res) => {
  return ok(res, await svc.updateProfile(req.user.id, req.body));
});

export const changePhone = asyncHandler(async (req, res) => {
  return ok(res, await svc.changePhone(req.user.id, req.body));
});

export const uploadAvatar = asyncHandler(async (req, res) => {
  return ok(res, await svc.uploadAvatar(req.user.id, req.file));
});

export const addPushToken = asyncHandler(async (req, res) => {
  return ok(res, await svc.registerPushToken(req.user.id, req.body));
});

export const removePushToken = asyncHandler(async (req, res) => {
  await svc.removePushToken(req.user.id, req.params.token);
  return noContent(res);
});

export const getPrefs = asyncHandler(async (req, res) => {
  return ok(res, await svc.getNotificationPrefs(req.user.id));
});

export const updatePrefs = asyncHandler(async (req, res) => {
  return ok(res, await svc.updateNotificationPrefs(req.user.id, req.body));
});
