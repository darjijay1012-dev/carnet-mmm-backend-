import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, paginated } from "../admin.response.js";
import * as svc from "./returns.service.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const summary = asyncHandler(async (_req, res) => ok(res, await svc.summary()));
export const approve = asyncHandler(async (req, res) => ok(res, await svc.approve(req.params.id, req.body, req)));
export const reject = asyncHandler(async (req, res) => ok(res, await svc.reject(req.params.id, req.body, req)));
export const refund = asyncHandler(async (req, res) => ok(res, await svc.refund(req.params.id, req.body, req)));
export const complete = asyncHandler(async (req, res) => ok(res, await svc.complete(req.params.id, req)));
export const getById = asyncHandler(async (req, res) => ok(res, await svc.getById(req.params.id)));
export const pickup = asyncHandler(async (req, res) => ok(res, await svc.pickup(req.params.id, req.body, req)));
export const picked = asyncHandler(async (req, res) => ok(res, await svc.picked(req.params.id, req)));
export const received = asyncHandler(async (req, res) => ok(res, await svc.received(req.params.id, req.body ?? {}, req)));
export const restock = asyncHandler(async (req, res) => ok(res, await svc.restock(req.params.id, req)));
export const refundStatus = asyncHandler(async (req, res) => ok(res, await svc.refundStatus(req.params.id, req)));
