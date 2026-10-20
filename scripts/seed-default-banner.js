/**
 * Seeds the evergreen home-hero banner.
 *
 * The app used to carry this artwork hardcoded ("STUDENT SALE / Back to School
 * / Up to 30% Off"), which meant changing it needed a Play release. It now
 * lives here as an ordinary banner row flagged `isDefault`, so the store owner
 * edits it from Banners & Offers like any other. It holds the hero slot
 * whenever no campaign banner is live.
 *
 * Safe to re-run: it updates the existing default rather than adding another.
 *
 *   node scripts/seed-default-banner.js
 */
import mongoose from "mongoose";
import { connectDatabase } from "../src/config/database.js";
import Banner from "../src/modules/coupon/offer.model.js";

const DEFAULT_HERO = {
  placement: "home_hero",
  tag: "STUDENT SALE",
  title: "Back to School",
  subtitle: "Up to 30% Off",
  ctaText: "Shop Now →",
  deepLink: "/products",
  // No image: the app renders this as a text hero over its built-in artwork,
  // exactly as the old hardcoded banner looked.
  imageUrl: null,
  isDefault: true,
  isActive: true,
  // Behind any campaign banner, which is what `isDefault` already guarantees;
  // this only orders it against another default, should one ever exist.
  sortOrder: 100,
  startsAt: new Date(),
  endsAt: null,
  deletedAt: null,
};

await connectDatabase();
try {
  const existing = await Banner.findOne({ placement: "home_hero", isDefault: true, deletedAt: null });
  if (existing) {
    Object.assign(existing, { ...DEFAULT_HERO, startsAt: existing.startsAt });
    await existing.save();
    console.log("Updated existing default hero banner:", existing._id);
  } else {
    const created = await Banner.create(DEFAULT_HERO);
    console.log("Created default hero banner:", created._id);
  }
} finally {
  await mongoose.disconnect();
}
