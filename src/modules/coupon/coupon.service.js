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

const TYPE_LABEL = { percent: "percentage", flat: "flat", freeship: "freeship" };
const STATUS_ORDER = { available: 0, locked: 1, used: 2 };
const inr = (n) => `₹${Math.ceil(n).toLocaleString("en-IN")}`;

/**
 * Coupons for the customer's coupon screen, each with a `status`:
 *
 *   available – applies to the current cart right now
 *   locked    – live, but the cart doesn't qualify yet; `reason` says why
 *               ("Add ₹120 more…") so the customer can act on it
 *   used      – this customer has spent their allowance; shown greyed out in
 *               a separate section instead of an Apply button that can only
 *               fail with "already used"
 *
 * Never returned: expired, not-yet-started, paused, or globally exhausted
 * coupons — nobody can use those, so listing them only invites a failed tap.
 */
export const listAvailable = async ({ userId, subtotal = 0, productIds = [], categoryIds = [] }) => {
  const now = new Date();
  const coupons = await Coupon.find({
    isActive: true,
    expiresAt: mongoose.trusted({ $gt: now }),
    startsAt: mongoose.trusted({ $lte: now }),
  })
    .sort({ expiresAt: 1 })
    .lean();

  // How many times this customer has redeemed each coupon, and when last.
  const usage = new Map();
  if (userId) {
    const rows = await CouponUsage.aggregate([
      { $match: { userId } },
      { $group: { _id: "$couponId", count: { $sum: 1 }, lastUsedAt: { $max: "$createdAt" } } },
    ]);
    for (const r of rows) usage.set(r._id, r);
  }

  return coupons
    .filter((c) => c.usageLimit == null || (c.usedCount ?? 0) < c.usageLimit)
    .map((c) => {
      const mine = usage.get(c._id);
      const usedUp = c.perUserLimit != null && (mine?.count ?? 0) >= c.perUserLimit;
      const categoryOk =
        !c.eligibleCategoryIds?.length || categoryIds.some((id) => c.eligibleCategoryIds.includes(id));
      const productOk =
        !c.eligibleProductIds?.length || productIds.some((id) => c.eligibleProductIds.includes(id));
      const shortBy = Math.max(0, (c.minOrder ?? 0) - subtotal);

      let status = "available";
      let reason = null;
      if (usedUp) {
        status = "used";
        reason = "You've already used this coupon";
      } else if (!categoryOk || !productOk) {
        status = "locked";
        reason = "Doesn't apply to the items in your cart";
      } else if (shortBy > 0) {
        status = "locked";
        reason = `Add ${inr(shortBy)} more to use this coupon`;
      }

      return {
        id: c._id,
        code: c.code,
        title: c.title,
        description: c.description,
        type: TYPE_LABEL[c.type] ?? c.type,
        value: c.value,
        // Both spellings: older app builds read `minOrder`, current ones
        // read `minOrderValue`.
        minOrder: c.minOrder,
        minOrderValue: c.minOrder,
        maxDiscount: c.maxDiscount,
        startsAt: c.startsAt,
        expiresAt: c.expiresAt,
        status,
        reason,
        eligible: status === "available",
        usedAt: usedUp ? mine.lastUsedAt : null,
        applied: false,
      };
    })
    .sort((a, b) => STATUS_ORDER[a.status] - STATUS_ORDER[b.status]);
};

/** Count a coupon as spent by an order that has really been placed. */
export const recordCouponUsage = async ({ couponId, code, userId, orderId, discount }, { session = null } = {}) => {
  await CouponUsage.create([{ couponId, code, userId, orderId, discount }], { session });
  await Coupon.updateOne({ _id: couponId }, { $inc: { usedCount: 1 } }, { session });
};

/**
 * Give a coupon back when the order that spent it is cancelled before it was
 * fulfilled (payment abandoned, customer or store cancel). Without this a
 * customer whose payment failed could never use a one-per-customer coupon
 * again. Idempotent: the usage rows are deleted, so a second call finds none.
 */
export const releaseCouponUsage = async (orderId, { session = null } = {}) => {
  if (!orderId) return 0;
  const rows = await CouponUsage.find({ orderId }).session(session).lean();
  if (!rows.length) return 0;
  await CouponUsage.deleteMany({ orderId }, { session });
  const perCoupon = new Map();
  for (const r of rows) perCoupon.set(r.couponId, (perCoupon.get(r.couponId) ?? 0) + 1);
  for (const [couponId, n] of perCoupon) {
    // Guarded so a double release can never push the counter below zero.
    await Coupon.updateOne(
      { _id: couponId, usedCount: mongoose.trusted({ $gte: n }) },
      { $inc: { usedCount: -n } },
      { session },
    );
  }
  return rows.length;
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
