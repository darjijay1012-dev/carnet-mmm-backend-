import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import { bannersFor } from "../coupon/homeTop.js";
import { HEADER_LOOK } from "../coupon/offer.model.js";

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
  layout: b.layout ?? "picture",
  ...(b.layout === "header" ? { look: { ...HEADER_LOOK, ...b.look } } : {}),
});

router.get(
  "/banners",
  asyncHandler(async (req, res) => {
    const now = new Date();
    // `?headers=1`: this app version can draw header banners. Without it they
    // are left out, or an older app would show the bare cut-out as a banner.
    const headers = req.query.headers === "1";
    const [hero, promo] = await Promise.all([
      bannersFor("home_hero", now, { headers }),
      bannersFor("home_promo", now, { headers: false }),
    ]);
    return ok(res, {
      hero: hero.map(mapBanner),
      promoTiles: promo.map(mapBanner),
    });
  }),
);

export default router;
