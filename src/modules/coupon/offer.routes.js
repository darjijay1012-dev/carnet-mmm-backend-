import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import Banner, { FlashSale } from "./offer.model.js";

const router = Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const now = new Date();
    const [flash, banners] = await Promise.all([
      FlashSale.findOne({ isActive: true, endsAt: { $gt: now } }).lean(),
      Banner.find({
        placement: "offers",
        isActive: true,
        deletedAt: null,
        $and: [
          { $or: [{ startsAt: null }, { startsAt: { $lte: now } }] },
          { $or: [{ endsAt: null }, { endsAt: { $gt: now } }] },
        ],
      })
        .sort({ sortOrder: 1, createdAt: -1 })
        .lean(),
    ]);

    return ok(res, {
      flashSale: flash
        ? { title: flash.title, endsAt: flash.endsAt, ctaCollection: flash.ctaCollection }
        : null,
      banners: banners.map((b) => ({
        id: b._id,
        imageUrl: b.imageUrl,
        ctaText: b.ctaText,
        deepLink: b.deepLink,
        title: b.title,
      })),
    });
  }),
);

export default router;
