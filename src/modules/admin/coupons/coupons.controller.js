import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created, paginated } from "../admin.response.js";
import * as svc from "./coupons.service.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const counts = asyncHandler(async (_req, res) => ok(res, await svc.counts()));
export const create = asyncHandler(async (req, res) => created(res, await svc.create(req.body, req)));
export const update = asyncHandler(async (req, res) => ok(res, await svc.update(req.params.id, req.body, req)));
export const remove = asyncHandler(async (req, res) => ok(res, await svc.remove(req.params.id, req)));
export const toggle = asyncHandler(async (req, res) => ok(res, await svc.toggle(req.params.id, req.body, req)));
export const duplicate = asyncHandler(async (req, res) => created(res, await svc.duplicate(req.params.id, req)));
export const analytics = asyncHandler(async (req, res) => ok(res, await svc.analytics(req.params.id)));
export const validateCode = asyncHandler(async (req, res) => ok(res, await svc.validateCode(req.query.code)));
