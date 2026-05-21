import asyncHandler from "../../utils/asyncHandler.js";
import { ok, noContent } from "../../utils/ApiResponse.js";
import * as svc from "./wishlist.service.js";

export const list = asyncHandler(async (req, res) => ok(res, await svc.list(req.user.id)));
export const add = asyncHandler(async (req, res) => ok(res, await svc.add(req.user.id, req.body.productId)));
export const remove = asyncHandler(async (req, res) => {
  await svc.remove(req.user.id, req.params.productId);
  return noContent(res);
});
export const moveAll = asyncHandler(async (req, res) => ok(res, await svc.moveAllToCart(req.user.id)));
