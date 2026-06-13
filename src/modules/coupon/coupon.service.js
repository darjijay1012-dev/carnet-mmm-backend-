import mongoose from "mongoose";
import ApiError from "../../utils/ApiError.js";
import Coupon, { CouponUsage } from "./coupon.model.js";

const computeDiscount = (coupon, subtotal) => {
  if (coupon.type === "percent") {
    let d = Math.round((subtotal * coupon.value) / 100);
    if (coupon.maxDiscount != null) d = Math.min(d, coupon.maxDiscount);
    return d;
  }
  if (coupon.type === "freeship") return 0;
  return Math.min(coupon.value, subtotal);
};

/**
 * Resolve a coupon against the current cart context.
 * Returns { coupon, discount, eligible, reason }.
 */
export const evaluateCoupon = async ({ code, userId, subtotal, productIds = [], categoryIds = [] }) => {
  if (!code) return null;
  const coupon = await Coupon.findOne({ code: code.toUpperCase(), isActive: true });
  if (!coupon) throw ApiError.badRequest("COUPON_NOT_FOUND", "Coupon not found", { field: "code" });
  if (coupon.expiresAt < new Date()) throw ApiError.gone("COUPON_EXPIRED", "Coupon has expired");
  if (coupon.startsAt > new Date())
    throw ApiError.badRequest("COUPON_NOT_STARTED", "Coupon not active yet");
  if (subtotal < coupon.minOrder)
    throw ApiError.badRequest(
      "COUPON_MIN_ORDER",
      `Minimum order ₹${coupon.minOrder} required for this coupon`,
    );
  if (coupon.eligibleCategoryIds.length) {
    const ok = categoryIds.some((c) => coupon.eligibleCategoryIds.includes(c));
    if (!ok) throw ApiError.badRequest("COUPON_INELIGIBLE", "Coupon doesn't apply to these items");
  }
  if (coupon.eligibleProductIds.length) {
    const ok = productIds.some((p) => coupon.eligibleProductIds.includes(p));
    if (!ok) throw ApiError.badRequest("COUPON_INELIGIBLE", "Coupon doesn't apply to these items");
  }
  if (coupon.usageLimit != null && coupon.usedCount >= coupon.usageLimit) {
    throw ApiError.badRequest("COUPON_EXHAUSTED", "Coupon limit reached");
  }
  if (userId && coupon.perUserLimit != null) {
    const used = await CouponUsage.countDocuments({ userId, couponId: coupon._id });
    if (used >= coupon.perUserLimit) {
      throw ApiError.badRequest("COUPON_USED", "You have already used this coupon");
    }
  }

  const discount = computeDiscount(coupon, subtotal);
  return { coupon, discount, eligible: true };
};

export const listAvailable = async ({ userId, subtotal = 0, productIds = [], categoryIds = [] }) => {
  const coupons = await Coupon.find({ isActive: true, expiresAt: mongoose.trusted({ $gt: new Date() }) })
    .sort({ expiresAt: 1 })
    .lean();

  const used = await CouponUsage.find({ userId })
    .select("couponId")
    .lean()
    .then((rs) => new Set(rs.map((r) => r.couponId)));

  return coupons
    .map((c) => {
      const eligible =
        subtotal >= c.minOrder &&
        (!c.eligibleCategoryIds.length || categoryIds.some((id) => c.eligibleCategoryIds.includes(id))) &&
        (!c.eligibleProductIds.length || productIds.some((id) => c.eligibleProductIds.includes(id))) &&
        !used.has(c._id);
      return {
        code: c.code,
        title: c.title,
        description: c.description,
        minOrder: c.minOrder,
        maxDiscount: c.maxDiscount,
        expiresAt: c.expiresAt,
        eligible,
        applied: false,
      };
    });
};

export const validateCode = async ({ code, userId, subtotal, productIds, categoryIds }) => {
  const result = await evaluateCoupon({ code, userId, subtotal, productIds, categoryIds });
  if (!result) throw ApiError.badRequest("COUPON_REQUIRED", "Missing coupon code");
  return {
    valid: true,
    discount: result.discount,
    newTotal: Math.max(0, subtotal - result.discount),
  };
};
