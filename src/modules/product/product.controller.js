import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import * as svc from "./product.service.js";

export const list = asyncHandler(async (req, res) => {
  return ok(res, await svc.listProducts(req.validatedQuery));
});

export const collections = asyncHandler(async (req, res) => {
  return ok(res, await svc.collections(req.user));
});

export const detail = asyncHandler(async (req, res) => {
  return ok(res, await svc.getProduct(req.params.id, req.user));
});

export const related = asyncHandler(async (req, res) => {
  return ok(res, await svc.getRelated(req.params.id));
});

export const ratingBreakdown = asyncHandler(async (req, res) => {
  return ok(res, await svc.getRatingBreakdown(req.params.id));
});
