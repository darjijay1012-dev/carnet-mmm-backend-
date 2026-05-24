import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, paginated } from "../admin.response.js";
import * as svc from "./delivery.service.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const agents = asyncHandler(async (_req, res) => ok(res, await svc.agents()));
export const updateTracking = asyncHandler(async (req, res) =>
  ok(res, await svc.updateTracking(req.params.orderId, req.body, req)),
);
export const assign = asyncHandler(async (req, res) =>
  ok(res, await svc.assign(req.params.orderId, req.body, req)),
);
export const sync = asyncHandler(async (req, res) => ok(res, await svc.syncShiprocket(req)));
