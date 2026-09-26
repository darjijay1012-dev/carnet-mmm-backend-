import mongoose from "mongoose";
import User from "../modules/user/user.model.js";
import Order from "../modules/order/order.model.js";
import Review from "../modules/review/review.model.js";
import { sendCampaignPush } from "../services/pushPolicy.service.js";

const t = (op) => mongoose.trusted(op);
const MS_DAY = 24 * 60 * 60 * 1000;
const SCAN_LIMIT = 2000;
const day = () => new Date().toISOString().slice(0, 10);

/**
 * Win back customers who have drifted.
 *
 * Bucketed at 30/60/90 days rather than "anyone older than 30 days" so a lapsed
 * customer gets three nudges spread over months instead of one nudge and then
 * silence — and so the dedupe key can encode which bucket they were in.
 */
export const winBackInactive = {
  key: "win-back-inactive",
  title: "Win back inactive customers",
  description: "Re-engagement push at 30, 60 and 90 days since last sign-in.",
  schedule: "0 17 * * 2",
  category: "lifecycle",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const buckets = params.buckets ?? [30, 60, 90];
    const now = Date.now();
    let sent = 0;

    for (const days of buckets) {
      // A one-week window per bucket, so a customer crosses each boundary once
      // rather than matching "older than 30 days" forever.
      const older = new Date(now - (days + 7) * MS_DAY);
      const newer = new Date(now - days * MS_DAY);

      const users = await User.find({
        isBlocked: false,
        "pushTokens.0": t({ $exists: true }),
        lastLoginAt: t({ $gte: older, $lt: newer }),
      })
        .select("_id name")
        .limit(SCAN_LIMIT)
        .lean();
      if (!users.length) continue;

      const recipients = users.map((u) => ({
        user: u._id,
        dedupeKey: `winback:${days}`,
        type: "win_back",
        title: u.name ? `We've missed you, ${u.name}` : "We've missed you",
        body: "New arrivals and fresh deals are waiting. Take a look at what's changed.",
        deepLink: "/home",
      }));
      const r = await sendCampaignPush({ campaignKey: "win-back-inactive", recipients });
      sent += r.sent;
    }
    return { affected: sent };
  },
};

/**
 * Birthday greeting. `dob` has been collected on the user profile all along and
 * never used for anything.
 */
export const birthdayOffer = {
  key: "birthday-offer",
  title: "Birthday greeting",
  description: "Sends a birthday message to customers whose date of birth is today.",
  schedule: "0 9 * * *",
  category: "lifecycle",
  defaultEnabled: true,
  async handler() {
    const today = new Date();
    // Match on month+day only — the stored year is the birth year, so a plain
    // date comparison would never hit.
    const users = await User.aggregate([
      { $match: { isBlocked: false, dob: { $ne: null }, "pushTokens.0": { $exists: true } } },
      {
        $addFields: {
          dobMonth: { $month: "$dob" },
          dobDay: { $dayOfMonth: "$dob" },
        },
      },
      { $match: { dobMonth: today.getMonth() + 1, dobDay: today.getDate() } },
      { $project: { name: 1 } },
      { $limit: SCAN_LIMIT },
    ]);
    if (!users.length) return { affected: 0 };

    const recipients = users.map((u) => ({
      user: u._id,
      dedupeKey: `birthday:${today.getFullYear()}`,
      type: "birthday",
      title: u.name ? `Happy birthday, ${u.name}!` : "Happy birthday!",
      body: "Treat yourself — have a look at what's new in store today.",
      deepLink: "/offers",
    }));

    const r = await sendCampaignPush({ campaignKey: "birthday-offer", recipients });
    return { affected: r.sent, detail: r };
  },
};

/** Nudge customers who last ordered a while ago. */
export const reorderReminder = {
  key: "reorder-reminder",
  title: "Reorder reminder",
  description: "Prompts customers who haven't ordered in 30+ days to restock.",
  schedule: "0 10 * * *",
  category: "lifecycle",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const days = params.days ?? 30;
    const now = Date.now();
    const older = new Date(now - (days + 3) * MS_DAY);
    const newer = new Date(now - days * MS_DAY);

    // Last delivered order inside the window, and nothing since.
    const recent = await Order.aggregate([
      { $match: { status: "delivered" } },
      { $sort: { placedAt: -1 } },
      { $group: { _id: "$userId", lastAt: { $first: "$placedAt" }, lastOrder: { $first: "$_id" } } },
      { $match: { lastAt: { $gte: older, $lt: newer } } },
      { $limit: SCAN_LIMIT },
    ]);
    if (!recent.length) return { affected: 0 };

    const recipients = recent.map((r) => ({
      user: r._id,
      dedupeKey: `reorder:${r.lastOrder}`,
      type: "reorder_reminder",
      title: "Running low?",
      body: "It's been a while since your last order. Reorder your essentials in a couple of taps.",
      deepLink: "/orders",
    }));

    const r = await sendCampaignPush({ campaignKey: "reorder-reminder", recipients });
    return { affected: r.sent, detail: r };
  },
};

/**
 * Ask for a review three days after delivery — long enough that the customer
 * has used the product, soon enough that they still remember ordering it.
 */
export const reviewRequest = {
  key: "review-request",
  title: "Review request",
  description: "Asks for a product review 3 days after an order was delivered.",
  schedule: "0 19 * * *",
  category: "lifecycle",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const afterDays = params.afterDays ?? 3;
    const start = new Date(Date.now() - (afterDays + 1) * MS_DAY);
    const end = new Date(Date.now() - afterDays * MS_DAY);

    const delivered = await Order.find({
      status: "delivered",
      updatedAt: t({ $gte: start, $lt: end }),
    })
      .select("userId items")
      .limit(SCAN_LIMIT)
      .lean();
    if (!delivered.length) return { affected: 0 };

    // Skip anyone who already reviewed something from that order.
    const reviewed = new Set(
      (
        await Review.find({
          userId: t({ $in: delivered.map((o) => o.userId) }),
          orderId: t({ $in: delivered.map((o) => o._id) }),
        })
          .select("orderId")
          .lean()
      ).map((r) => r.orderId),
    );

    const recipients = delivered
      .filter((o) => !reviewed.has(o._id) && o.items?.length)
      .map((o) => ({
        user: o.userId,
        dedupeKey: `review-req:${o._id}`,
        type: "review_request",
        title: "How was your order?",
        body: `Tell others what you think of ${o.items[0].name}. It takes a minute.`,
        deepLink: `/order/${o._id}`,
        payload: { orderId: o._id, productId: o.items[0].productId },
      }));

    const r = await sendCampaignPush({ campaignKey: "review-request", recipients });
    return { affected: r.sent, detail: r };
  },
};

export { day };
