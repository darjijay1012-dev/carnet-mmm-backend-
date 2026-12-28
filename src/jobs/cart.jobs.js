import mongoose from "mongoose";
import Cart from "../modules/cart/cart.model.js";
import Order from "../modules/order/order.model.js";
import Product from "../modules/product/product.model.js";
import PriceSnapshot from "../modules/product/priceSnapshot.model.js";
import { sendCampaignPush } from "../services/pushPolicy.service.js";

const t = (op) => mongoose.trusted(op);
const MS_HOUR = 60 * 60 * 1000;
const INR = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;

// Every cart query is capped. An unbounded scan is fine on a seed database and
// takes the container down once the store has real traffic.
const SCAN_LIMIT = 500;

/**
 * Nudge customers whose cart has sat untouched.
 *
 * The dedupe key is a signature of the cart's contents, not the cart id, so a
 * customer is reminded once per distinct basket: adding an item makes it a new
 * basket worth one more nudge, while leaving it alone stays silent.
 */
export const abandonedCart = {
  key: "abandoned-cart",
  title: "Forgot something in the cart",
  description: "Reminds customers who left items in their cart for 4 hours or more.",
  schedule: "0 */4 * * *",
  category: "offers",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const staleHours = params.staleHours ?? 4;
    const cutoff = new Date(Date.now() - staleHours * MS_HOUR);

    const carts = await Cart.find({
      updatedAt: t({ $lt: cutoff }),
      "items.0": t({ $exists: true }),
    })
      .limit(SCAN_LIMIT)
      .lean();
    if (!carts.length) return { affected: 0 };

    // Anyone who has ordered since the cart went quiet has moved on.
    const orderedSince = await Order.distinct("userId", {
      userId: t({ $in: carts.map((c) => c.userId) }),
      placedAt: t({ $gte: cutoff }),
    });
    const ordered = new Set(orderedSince);

    const recipients = carts
      .filter((c) => !ordered.has(c.userId))
      .map((c) => {
        const count = c.items.reduce((n, i) => n + i.qty, 0);
        const signature = c.items
          .map((i) => `${i.productId}x${i.qty}`)
          .sort()
          .join("|");
        return {
          user: c.userId,
          dedupeKey: `cart:${hash(signature)}`,
          type: "cart_reminder",
          title: "Still thinking it over?",
          body: `You left ${count} item${count === 1 ? "" : "s"} in your cart. Check out before they sell out.`,
          deepLink: "/cart",
        };
      });

    const r = await sendCampaignPush({ campaignKey: "abandoned-cart", recipients });
    return { affected: r.sent, detail: r };
  },
};

/**
 * Tell customers when something already in their cart got cheaper — the
 * strongest nudge available, because they have already chosen the product.
 */
export const cartPriceDrop = {
  key: "cart-price-drop",
  title: "Cheaper now: item in the cart",
  description: "Tells customers when something in their cart costs less.",
  schedule: "0 15 * * *",
  category: "offers",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const minDropPct = params.minDropPct ?? 5;
    const carts = await Cart.find({ "items.0": t({ $exists: true }) }).limit(SCAN_LIMIT).lean();
    if (!carts.length) return { affected: 0 };

    const productIds = [...new Set(carts.flatMap((c) => c.items.map((i) => i.productId)))];
    const [products, snapshots] = await Promise.all([
      Product.find({ _id: t({ $in: productIds }), isActive: true })
        .select("name salePrice thumbnail slug")
        .lean(),
      PriceSnapshot.find({ _id: t({ $in: productIds }) }).lean(),
    ]);

    const priceBefore = new Map(snapshots.map((s) => [s._id, s.salePrice]));
    const dropped = new Map();
    for (const p of products) {
      const before = priceBefore.get(p._id);
      if (before === undefined || p.salePrice >= before) continue;
      const pct = ((before - p.salePrice) / before) * 100;
      if (pct >= minDropPct) dropped.set(p._id, { ...p, before, pct: Math.round(pct) });
    }
    if (!dropped.size) return { affected: 0 };

    const recipients = [];
    for (const c of carts) {
      const hit = c.items.map((i) => dropped.get(i.productId)).find(Boolean);
      if (!hit) continue;
      recipients.push({
        user: c.userId,
        dedupeKey: `cart-drop:${hit._id}:${hit.salePrice}`,
        type: "price_drop",
        title: `${hit.pct}% off something in your cart`,
        body: `${hit.name} is now ${INR(hit.salePrice)}, down from ${INR(hit.before)}.`,
        deepLink: "/cart",
        payload: { productId: hit._id },
      });
    }

    const r = await sendCampaignPush({ campaignKey: "cart-price-drop", recipients });
    return { affected: r.sent, detail: r };
  },
};

/** Stable short signature so the dedupe key stays a sane length. */
function hash(input) {
  let h = 0;
  for (let i = 0; i < input.length; i += 1) {
    h = (h << 5) - h + input.charCodeAt(i);
    h |= 0;
  }
  return Math.abs(h).toString(36);
}
