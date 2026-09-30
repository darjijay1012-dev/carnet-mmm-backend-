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

/** Days an expired coupon stays visible in the admin "Expired" tab before deletion. */
export const EXPIRED_COUPON_GRACE_DAYS = 7;

/**
 * Housekeeping for expired coupons, in two steps:
 *   1. flip them inactive the moment they expire (customers stop seeing them
 *      immediately anyway — the app's list filters on expiry at read time);
 *   2. delete them once they have been expired for `graceDays`, so the admin
 *      list doesn't fill up with dead codes. The grace period leaves time to
 *      extend a coupon that expired by mistake.
 *
 * Deleting is safe: orders keep their own `couponCode` and `discount`, so no
 * order, invoice or report reads the coupon document. Usage rows are removed
 * with it — they only exist to enforce per-customer limits on a live coupon.
 */
export const deactivateExpiredCoupons = {
  key: "deactivate-expired-coupons",
  title: "Expire & clean up coupons",
  description: `Marks coupons inactive when they expire and deletes them ${EXPIRED_COUPON_GRACE_DAYS} days later.`,
  schedule: "0 1 * * *",
  category: "maintenance",
  defaultEnabled: true,
  async handler({ params = {} } = {}) {
    const now = new Date();
    const graceDays = Number(params.graceDays ?? EXPIRED_COUPON_GRACE_DAYS);
    const deactivated = await Coupon.updateMany(
      { isActive: true, expiresAt: t({ $lt: now }) },
      { $set: { isActive: false } },
    );

    const purgeBefore = new Date(now.getTime() - graceDays * MS_DAY);
    const doomed = await Coupon.find({ expiresAt: t({ $lt: purgeBefore }) })
      .select("_id")
      .lean();
    let deleted = 0;
    if (doomed.length) {
      const ids = doomed.map((c) => c._id);
      await CouponUsage.deleteMany({ couponId: t({ $in: ids }) });
      const res = await Coupon.deleteMany({ _id: t({ $in: ids }) });
      deleted = res.deletedCount ?? 0;
    }
    return { affected: (deactivated.modifiedCount ?? 0) + deleted, detail: { deactivated: deactivated.modifiedCount ?? 0, deleted } };
  },
};

export { day };
