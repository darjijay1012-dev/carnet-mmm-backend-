import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created, paginated } from "../admin.response.js";
import * as svc from "./notifications.service.js";

export const send = asyncHandler(async (req, res) => created(res, await svc.send(req.body, req)));

export const history = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.history(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const detail = asyncHandler(async (req, res) => ok(res, await svc.getById(req.params.id)));
export const cancel = asyncHandler(async (req, res) => ok(res, await svc.cancel(req.params.id, req)));
export const audienceCount = asyncHandler(async (req, res) => ok(res, await svc.audienceCount(req.query)));
export const stats = asyncHandler(async (req, res) => ok(res, await svc.stats(req.params.id)));
export const schedule = asyncHandler(async (req, res) => created(res, await svc.schedule(req.body, req)));

// In-app admin notification feed (the top-bar bell).
export const feed = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.feed(req.query);
  return paginated(res, data, meta);
});
export const feedUnreadCount = asyncHandler(async (req, res) => ok(res, await svc.feedUnreadCount()));
export const feedMarkRead = asyncHandler(async (req, res) => ok(res, await svc.markFeedRead(req.params.id)));
export const feedMarkAllRead = asyncHandler(async (req, res) => ok(res, await svc.markAllFeedRead()));
