import asyncHandler from "../../utils/asyncHandler.js";
import { ok, noContent } from "../../utils/ApiResponse.js";
import * as svc from "./search.service.js";

export const suggest = asyncHandler(async (req, res) => {
  return ok(res, await svc.suggestions(String(req.query.q ?? "")));
});

export const recent = asyncHandler(async (req, res) => {
  return ok(res, await svc.getRecent(req.user.id));
});

export const clear = asyncHandler(async (req, res) => {
  await svc.clearRecent(req.user.id);
  return noContent(res);
});

export const trending = asyncHandler(async (_req, res) => {
  return ok(res, await svc.trending());
});

export { svc as searchService };
