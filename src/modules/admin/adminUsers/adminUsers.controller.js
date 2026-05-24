import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created, paginated } from "../admin.response.js";
import * as svc from "./adminUsers.service.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const create = asyncHandler(async (req, res) => created(res, await svc.create(req.body, req)));
export const update = asyncHandler(async (req, res) => ok(res, await svc.update(req.params.id, req.body, req)));
export const setStatus = asyncHandler(async (req, res) => ok(res, await svc.setStatus(req.params.id, req.body, req)));
export const remove = asyncHandler(async (req, res) => ok(res, await svc.remove(req.params.id, req)));
export const resendInvitation = asyncHandler(async (req, res) => ok(res, await svc.resendInvitation(req.params.id, req)));
export const permissions = asyncHandler(async (_req, res) => ok(res, await svc.permissionsCatalog()));
