import mongoose from "mongoose";
import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import Banner from "../coupon/offer.model.js";
import { ttlCache } from "../../utils/ttlCache.js";

const router = Router();

const mapBanner = (b) => ({
  id: b._id,
  title: b.title,
  subtitle: b.subtitle,
  tag: b.tag,
  imageUrl: b.imageUrl,
  ctaText: b.ctaText,
  deepLink: b.deepLink,
  theme: b.theme,
});

/**
 * Live right now: switched on, not deleted, already started and not yet ended.
 * An empty `startsAt`/`endsAt` means "from now" / "no end", which is what a
 * banner published without dates gets.
 *
 * sanitizeFilter wraps a raw `{ $gt }` in `$eq` (CastError), so operators here
 * are marked trusted.
 */
const liveNow = (now) => ({
  isActive: true,
  deletedAt: null,
  $and: [
    { $or: [{ startsAt: null }, { startsAt: mongoose.trusted({ $lte: now }) }] },
    { $or: [{ endsAt: null }, { endsAt: mongoose.trusted({ $gt: now }) }] },
  ],
});

/**
 * The banners for one slot, newest campaign first.
 *
 * A slot can hold a default banner — the evergreen artwork that keeps the slot
 * from ever being empty. It is shown only while no campaign is running, so
 * scheduling a festive banner takes the slot over for its dates and hands it
 * back on its own afterwards, with no admin action and no app release.
 */
const forPlacement = async (placement, now) => {
  const active = liveNow(now);
  // `$ne: true`, not `false`: banners created before `isDefault` existed have
  // no such field at all, and `isDefault: false` would not match them.
  const campaigns = await Banner.find({ ...active, placement, isDefault: mongoose.trusted({ $ne: true }) })
    .sort({ sortOrder: 1, createdAt: -1 })
    .lean();
  if (campaigns.length) return campaigns;
  return Banner.find({ ...active, placement, isDefault: true })
    .sort({ sortOrder: 1, createdAt: -1 })
    .lean();
};

const loadHomeBanners = async () => {
  const now = new Date();
  const [hero, promo] = await Promise.all([forPlacement("home_hero", now), forPlacement("home_promo", now)]);
  return { hero: hero.map(mapBanner), promoTiles: promo.map(mapBanner) };
};

/**
 * 30 s: short enough that a scheduled campaign starts or ends within half a
 * minute of its time; admin banner writes drop it at once (admin.routes.js).
 */
export const getHomeBanners = ttlCache(30_000, loadHomeBanners);

router.get(
  "/banners",
  asyncHandler(async (_req, res) => ok(res, await getHomeBanners())),
);

export default router;
