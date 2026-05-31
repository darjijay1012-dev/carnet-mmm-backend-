import asyncHandler from "../../utils/asyncHandler.js";
import { ok, noContent } from "../../utils/ApiResponse.js";
import * as svc from "./cart.service.js";

export const getCart = asyncHandler(async (req, res) => ok(res, await svc.getCart(req.user.id)));
export const addItem = asyncHandler(async (req, res) =>
  ok(res, await svc.addItem(req.user.id, req.body)),
);
export const updateItem = asyncHandler(async (req, res) =>
  ok(res, await svc.updateItem(req.user.id, req.params.itemId, req.body.qty)),
);
export const removeItem = asyncHandler(async (req, res) =>
  ok(res, await svc.removeItem(req.user.id, req.params.itemId)),
);
export const clear = asyncHandler(async (req, res) => {
  await svc.clear(req.user.id);
  return noContent(res);
});
export const applyCoupon = asyncHandler(async (req, res) =>
  ok(res, await svc.applyCoupon(req.user.id, req.body.code)),
);
export const removeCoupon = asyncHandler(async (req, res) =>
  ok(res, await svc.removeCoupon(req.user.id)),
);

export const merge = asyncHandler(async (req, res) => {
  const { cart, dropped } = await svc.mergeGuestCart(req.user.id, req.body.items ?? []);
  return ok(res, { ...cart, dropped });
});
