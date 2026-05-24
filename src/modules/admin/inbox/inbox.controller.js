import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created, paginated } from "../admin.response.js";
import * as svc from "./inbox.service.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const detail = asyncHandler(async (req, res) => ok(res, await svc.getById(req.params.id)));
export const sendMessage = asyncHandler(async (req, res) =>
  created(res, await svc.sendMessage(req.params.id, req.body, req)),
);
export const updateStatus = asyncHandler(async (req, res) => ok(res, await svc.updateStatus(req.params.id, req.body)));
export const markRead = asyncHandler(async (req, res) => ok(res, await svc.markRead(req.params.id)));
export const unreadCount = asyncHandler(async (_req, res) => ok(res, await svc.unreadCount()));
export const createQuote = asyncHandler(async (req, res) =>
  created(res, await svc.createQuote(req.params.id, req.body, req)),
);
export const listQuickReplies = asyncHandler(async (_req, res) => ok(res, await svc.listQuickReplies()));
export const createQuickReply = asyncHandler(async (req, res) =>
  created(res, await svc.createQuickReply(req.body, req)),
);
