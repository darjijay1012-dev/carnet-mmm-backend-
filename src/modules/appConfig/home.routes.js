import mongoose from "mongoose";
import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import Banner from "../coupon/offer.model.js";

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

router.get(
  "/banners",
  asyncHandler(async (_req, res) => {
    const now = new Date();
    // sanitizeFilter wraps the inner `{ $gt }` in `$eq` (CastError); mark trusted.
    const active = {
      isActive: true,
      deletedAt: null,
      $or: [{ endsAt: null }, { endsAt: mongoose.trusted({ $gt: now }) }],
    };
    const [hero, promo] = await Promise.all([
      Banner.find({ ...active, placement: "home_hero" }).sort({ sortOrder: 1, createdAt: -1 }).lean(),
      Banner.find({ ...active, placement: "home_promo" }).sort({ sortOrder: 1, createdAt: -1 }).lean(),
    ]);
    return ok(res, {
      hero: hero.map(mapBanner),
      promoTiles: promo.map(mapBanner),
    });
  }),
);

export default router;
