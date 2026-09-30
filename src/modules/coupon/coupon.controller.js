import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import * as couponSvc from "./coupon.service.js";
import { couponContext, hydrateCart, getOrCreateCart } from "../cart/cart.service.js";

const cartContext = async (userId) => {
  const cart = await getOrCreateCart(userId);
  const hydrated = await hydrateCart(cart);
  return {
    userId,
    subtotal: hydrated.summary.subtotal,
    // Category ids were hard-coded to [] here, so a category-restricted coupon
    // could never be listed as usable or applied.
    ...couponContext(hydrated.items),
    appliedCode: hydrated.summary.appliedCouponCode,
  };
};

export const available = asyncHandler(async (req, res) => {
  const ctx = await cartContext(req.user.id);
  const data = await couponSvc.listAvailable(ctx);
  if (ctx.appliedCode) {
    const match = data.find((c) => c.code === ctx.appliedCode);
    if (match) match.applied = true;
  }
  return ok(res, { data });
});

export const validate = asyncHandler(async (req, res) => {
  const ctx = await cartContext(req.user.id);
  const result = await couponSvc.validateCode({ code: req.body.code, ...ctx });
  return ok(res, result);
});
