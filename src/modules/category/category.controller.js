import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import * as svc from "./category.service.js";

export const list = asyncHandler(async (_req, res) => {
  return ok(res, { data: await svc.listCategories() });
});

export const getBySlug = asyncHandler(async (req, res) => {
  return ok(res, await svc.getCategoryBySlug(req.params.slug));
});
