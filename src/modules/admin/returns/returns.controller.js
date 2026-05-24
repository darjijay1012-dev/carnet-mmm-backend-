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
