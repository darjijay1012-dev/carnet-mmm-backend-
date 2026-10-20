import mongoose from "mongoose";
import Banner from "../modules/coupon/offer.model.js";
import User from "../modules/user/user.model.js";
import { sendCampaignPush } from "../services/pushPolicy.service.js";

const t = (op) => mongoose.trusted(op);

/**
 * Announce an offer banner the moment it goes live.
 *
 * Banners are how the admin already schedules a promotion — they carry a start
 * date, an end date and a deep link. Reusing them means the store owner
 * schedules a flash sale once, in the place they already do it, and the push
 * follows automatically rather than needing a second, separately-timed action.
 *
 * Runs every 15 minutes so "live now" is true to within a quarter hour.
 */
export const flashSaleAlert = {
  key: "flash-sale-alert",
  title: "Flash sale alert",
  description: "Pushes an offer banner to customers as soon as its start date passes.",
  schedule: "*/15 * * * *",
  category: "offers",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const windowMinutes = params.windowMinutes ?? 30;
    const now = new Date();
    const since = new Date(now.getTime() - windowMinutes * 60 * 1000);

    const live = await Banner.find({
      isActive: true,
      deletedAt: null,
      placement: "offers",
      // Started within the last window and not yet finished. The dedupe ledger
      // is what actually guarantees one push per banner; this filter just keeps
      // the query small. An open-ended banner has no end date.
      startsAt: t({ $gte: since, $lte: now }),
      $or: [{ endsAt: null }, { endsAt: t({ $gt: now }) }],
    })
      .limit(10)
      .lean();
    if (!live.length) return { affected: 0 };

    const audience = await User.find({
      isBlocked: false,
      "pushTokens.0": t({ $exists: true }),
    })
      .select("_id")
      .limit(20000)
      .lean();
    if (!audience.length) return { affected: 0 };

    let sent = 0;
    for (const b of live) {
      const recipients = audience.map((u) => ({
        user: u._id,
        dedupeKey: `flash-sale:${b._id}`,
        type: "flash_sale",
        title: b.title,
        body: "Live now — limited time only. Tap to see the offer.",
        deepLink: b.deepLink ?? "/offers",
        imageUrl: b.imageUrl,
        payload: { bannerId: b._id },
      }));
      const r = await sendCampaignPush({ campaignKey: "flash-sale-alert", recipients });
      sent += r.sent;
    }
    return { affected: sent, detail: { banners: live.length } };
  },
};
