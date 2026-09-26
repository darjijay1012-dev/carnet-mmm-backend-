import mongoose from "mongoose";
import Coupon, { CouponUsage } from "../modules/coupon/coupon.model.js";
import User from "../modules/user/user.model.js";
import { sendCampaignPush } from "../services/pushPolicy.service.js";

const t = (op) => mongoose.trusted(op);
const MS_DAY = 24 * 60 * 60 * 1000;
const day = () => new Date().toISOString().slice(0, 10);

const broadcastAudience = () =>
  User.find({ isBlocked: false, "pushTokens.0": t({ $exists: true }) })
    .select("_id")
    .limit(20000)
    .lean();

const describe = (c) => {
  if (c.type === "percent") return `${c.value}% off`;
  if (c.type === "flat") return `₹${c.value} off`;
  return "free delivery";
};

/** Announce coupons that became usable today. */
export const newCouponAnnounce = {
  key: "new-coupon-announce",
  title: "New coupon announcement",
  description: "Pushes a coupon to all customers on the day it becomes active.",
  schedule: "0 12 * * *",
  category: "offers",
  defaultEnabled: true,
  async handler() {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start.getTime() + MS_DAY);

    const fresh = await Coupon.find({
      isActive: true,
      startsAt: t({ $gte: start, $lt: end }),
      expiresAt: t({ $gt: new Date() }),
    })
      .limit(10)
      .lean();
    if (!fresh.length) return { affected: 0 };

    const audience = await broadcastAudience();
    let sent = 0;
    for (const c of fresh) {
      const recipients = audience.map((u) => ({
        user: u._id,
        dedupeKey: `coupon-new:${c._id}`,
        type: "coupon_new",
        title: `New offer: ${describe(c)}`,
        body: `${c.title} — use code ${c.code}${c.minOrder ? ` on orders above ₹${c.minOrder}` : ""}.`,
        deepLink: "/offers",
        payload: { couponCode: c.code },
      }));
      const r = await sendCampaignPush({ campaignKey: "new-coupon-announce", recipients });
      sent += r.sent;
    }
    return { affected: sent, detail: { coupons: fresh.length } };
  },
};

/**
 * Last-chance reminder for coupons about to expire, sent only to customers who
 * have never redeemed that coupon — reminding someone about an offer they
 * already used reads as a mistake.
 */
export const couponExpiryReminder = {
  key: "coupon-expiry-reminder",
  title: "Coupon expiry reminder",
  description: "Reminds customers about an unused coupon expiring within 48 hours.",
  schedule: "0 18 * * *",
  category: "offers",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const hours = params.withinHours ?? 48;
    const now = new Date();
    const horizon = new Date(now.getTime() + hours * 60 * 60 * 1000);

    const expiring = await Coupon.find({
      isActive: true,
      expiresAt: t({ $gt: now, $lte: horizon }),
    })
      .limit(10)
      .lean();
    if (!expiring.length) return { affected: 0 };

    const audience = await broadcastAudience();
    let sent = 0;

    for (const c of expiring) {
      const used = new Set(await CouponUsage.distinct("userId", { couponId: c._id }));
      const recipients = audience
        .filter((u) => !used.has(u._id))
        .map((u) => ({
          user: u._id,
          dedupeKey: `coupon-expiring:${c._id}`,
          type: "coupon_expiring",
          title: "Your offer is about to expire",
          body: `${describe(c)} with code ${c.code} — ends ${c.expiresAt.toLocaleDateString("en-IN", { day: "numeric", month: "short" })}.`,
          deepLink: "/offers",
          payload: { couponCode: c.code },
        }));
      const r = await sendCampaignPush({ campaignKey: "coupon-expiry-reminder", recipients });
      sent += r.sent;
    }
    return { affected: sent, detail: { coupons: expiring.length } };
  },
};

/**
 * Housekeeping: flip expired coupons inactive so they stop appearing in the
 * app's offers list and in admin pickers.
 */
export const deactivateExpiredCoupons = {
  key: "deactivate-expired-coupons",
  title: "Deactivate expired coupons",
  description: "Marks coupons inactive once their expiry date has passed.",
  schedule: "0 1 * * *",
  category: "maintenance",
  defaultEnabled: true,
  async handler() {
    const res = await Coupon.updateMany(
      { isActive: true, expiresAt: t({ $lt: new Date() }) },
      { $set: { isActive: false } },
    );
    return { affected: res.modifiedCount ?? 0 };
  },
};

export { day };
