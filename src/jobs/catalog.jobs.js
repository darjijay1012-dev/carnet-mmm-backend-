import mongoose from "mongoose";
import Product from "../modules/product/product.model.js";
import PriceSnapshot from "../modules/product/priceSnapshot.model.js";
import Wishlist from "../modules/wishlist/wishlist.model.js";
import User from "../modules/user/user.model.js";
import { sendCampaignPush } from "../services/pushPolicy.service.js";

const t = (op) => mongoose.trusted(op);
const MS_DAY = 24 * 60 * 60 * 1000;
const INR = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;
const SCAN_LIMIT = 500;

const day = () => new Date().toISOString().slice(0, 10);

/** Ids of users who can receive a broadcast, capped so a big list can't OOM. */
const broadcastAudience = async (extraFilter = {}) =>
  User.find({ isBlocked: false, "pushTokens.0": t({ $exists: true }), ...extraFilter })
    .select("_id")
    .limit(20000)
    .lean();

/**
 * Price-drop alert for wishlisted products.
 *
 * Writes the new price back to PriceSnapshot at the end, which is what makes the
 * alert fire once per drop rather than every day until the price rises again.
 */
export const wishlistPriceDrop = {
  key: "wishlist-price-drop",
  title: "Cheaper now: item they liked",
  description: "Tells customers when something they saved with a heart costs less.",
  schedule: "30 10 * * *",
  category: "offers",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const minDropPct = params.minDropPct ?? 5;

    const wished = await Wishlist.find().limit(5000).lean();
    if (!wished.length) return { affected: 0 };

    const productIds = [...new Set(wished.map((w) => w.productId))];
    const [products, snapshots] = await Promise.all([
      Product.find({ _id: t({ $in: productIds }), isActive: true })
        .select("name salePrice slug")
        .lean(),
      PriceSnapshot.find({ _id: t({ $in: productIds }) }).lean(),
    ]);

    const before = new Map(snapshots.map((s) => [s._id, s.salePrice]));
    const dropped = new Map();
    for (const p of products) {
      const was = before.get(p._id);
      if (was === undefined || p.salePrice >= was) continue;
      const pct = ((was - p.salePrice) / was) * 100;
      if (pct >= minDropPct) dropped.set(p._id, { ...p, was, pct: Math.round(pct) });
    }

    const recipients = wished
      .filter((w) => dropped.has(w.productId))
      .map((w) => {
        const p = dropped.get(w.productId);
        return {
          user: w.userId,
          dedupeKey: `wish-drop:${p._id}:${p.salePrice}`,
          type: "price_drop",
          title: `${p.pct}% off your wishlist`,
          body: `${p.name} dropped to ${INR(p.salePrice)} from ${INR(p.was)}.`,
          deepLink: `/product/${p._id}`,
          payload: { productId: p._id },
        };
      });

    const r = await sendCampaignPush({ campaignKey: "wishlist-price-drop", recipients });

    // Re-baseline every product we looked at, whether or not it dropped, so a
    // price that falls in two steps is announced twice rather than compounding.
    await PriceSnapshot.bulkWrite(
      products.map((p) => ({
        updateOne: {
          filter: { _id: p._id },
          update: { $set: { salePrice: p.salePrice, capturedAt: new Date() } },
          upsert: true,
        },
      })),
      { ordered: false },
    );

    return { affected: r.sent, detail: r };
  },
};

/** Wishlisted product that just came back into stock. */
export const backInStock = {
  key: "back-in-stock",
  title: "Back in stock",
  description: "Tells customers when something they saved, and that was sold out, is here again.",
  schedule: "0 */6 * * *",
  category: "offers",
  defaultEnabled: true,
  async handler() {
    const wished = await Wishlist.find().limit(5000).lean();
    if (!wished.length) return { affected: 0 };

    const productIds = [...new Set(wished.map((w) => w.productId))];
    const restocked = await Product.find({
      _id: t({ $in: productIds }),
      isActive: true,
      stock: t({ $gt: 0 }),
      // Only products restocked recently — without this every in-stock
      // wishlisted item would qualify on the very first run.
      lastRestockedAt: t({ $gte: new Date(Date.now() - 7 * MS_DAY) }),
    })
      .select("name stock")
      .lean();
    if (!restocked.length) return { affected: 0 };

    const byId = new Map(restocked.map((p) => [p._id, p]));
    const recipients = wished
      .filter((w) => byId.has(w.productId))
      .map((w) => {
        const p = byId.get(w.productId);
        return {
          user: w.userId,
          dedupeKey: `restock:${p._id}:${day()}`,
          type: "back_in_stock",
          title: "Back in stock",
          body: `${p.name} is available again. Grab it before it goes.`,
          deepLink: `/product/${p._id}`,
          payload: { productId: p._id },
        };
      });

    const r = await sendCampaignPush({ campaignKey: "back-in-stock", recipients });
    return { affected: r.sent, detail: r };
  },
};

/**
 * Daily new-arrivals digest. Gated on the `newArrivals` preference, which is
 * off by default — this is the one campaign customers opt into rather than out
 * of, so it must not ride on the general `promotions` flag.
 */
export const newArrivalsDigest = {
  key: "new-arrivals-digest",
  title: "New products",
  description: "Tells customers what you added in the last day. Nothing is sent when there is nothing new.",
  schedule: "0 11 * * *",
  category: "offers",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const minProducts = params.minProducts ?? 3;
    const since = new Date(Date.now() - MS_DAY);

    const fresh = await Product.find({ isActive: true, createdAt: t({ $gte: since }) })
      .select("name")
      .limit(50)
      .lean();
    // Below the threshold it isn't a digest, it's noise — stay quiet.
    if (fresh.length < minProducts) return { affected: 0, detail: { newProducts: fresh.length } };

    const audience = await broadcastAudience({ "notificationPreferences.newArrivals": true });
    const recipients = audience.map((u) => ({
      user: u._id,
      dedupeKey: `new-arrivals:${day()}`,
      type: "new_arrivals",
      title: `${fresh.length} new arrivals today`,
      body: `Fresh in: ${fresh.slice(0, 3).map((p) => p.name).join(", ")}${fresh.length > 3 ? " and more" : ""}.`,
      deepLink: "/products?collection=new",
    }));

    const r = await sendCampaignPush({
      campaignKey: "new-arrivals-digest",
      recipients,
      preferenceKey: "newArrivals",
    });
    return { affected: r.sent, detail: r };
  },
};

/** Weekly roundup of the deepest discounts. */
export const weeklyDealsDigest = {
  key: "weekly-deals-digest",
  title: "Best offers of the week",
  description: "The five biggest discounts in your shop, once a week.",
  schedule: "0 11 * * 5",
  category: "offers",
  defaultEnabled: true,
  async handler() {
    const deals = await Product.aggregate([
      { $match: { isActive: true, stock: { $gt: 0 }, mrp: { $gt: 0 } } },
      {
        $addFields: {
          discountPct: {
            $multiply: [{ $divide: [{ $subtract: ["$mrp", "$salePrice"] }, "$mrp"] }, 100],
          },
        },
      },
      { $match: { discountPct: { $gte: 10 } } },
      { $sort: { discountPct: -1 } },
      { $limit: 5 },
      { $project: { name: 1, salePrice: 1, discountPct: 1 } },
    ]);
    if (!deals.length) return { affected: 0 };

    const top = deals[0];
    const audience = await broadcastAudience();
    const week = `${new Date().getFullYear()}-w${Math.ceil(new Date().getDate() / 7)}`;
    const recipients = audience.map((u) => ({
      user: u._id,
      dedupeKey: `weekly-deals:${week}`,
      type: "deal_digest",
      title: `This week: up to ${Math.round(top.discountPct)}% off`,
      body: `${top.name} and ${deals.length - 1} more deals, live now.`,
      deepLink: "/offers",
    }));

    const r = await sendCampaignPush({ campaignKey: "weekly-deals-digest", recipients });
    return { affected: r.sent, detail: { ...r, deals: deals.length } };
  },
};
