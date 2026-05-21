import { z } from "zod";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok, noContent } from "../../utils/ApiResponse.js";
import * as svc from "./notification.service.js";

export const querySchema = z.object({
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const list = asyncHandler(async (req, res) =>
  ok(res, await svc.list(req.user.id, req.validatedQuery)),
);

export const markRead = asyncHandler(async (req, res) =>
  ok(res, await svc.markRead(req.user.id, req.params.id)),
);

export const markAllRead = asyncHandler(async (req, res) => {
  await svc.markAllRead(req.user.id);
  return noContent(res);
});
