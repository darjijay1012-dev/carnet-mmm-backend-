import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, paginated } from "../admin.response.js";
import * as svc from "./reviews.service.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const summary = asyncHandler(async (_req, res) => ok(res, await svc.summary()));
export const approve = asyncHandler(async (req, res) => ok(res, await svc.approve(req.params.id, req)));
export const reject = asyncHandler(async (req, res) => ok(res, await svc.reject(req.params.id, req.body, req)));
export const flag = asyncHandler(async (req, res) => ok(res, await svc.flag(req.params.id, req.body, req)));
export const remove = asyncHandler(async (req, res) => ok(res, await svc.remove(req.params.id, req)));
export const reply = asyncHandler(async (req, res) => ok(res, await svc.reply(req.params.id, req.body, req)));
