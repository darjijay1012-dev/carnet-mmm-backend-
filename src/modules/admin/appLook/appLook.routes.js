import { Router } from "express";
import mongoose from "mongoose";
import { z } from "zod";
import validate from "../../../middlewares/validate.middleware.js";
import asyncHandler from "../../../utils/asyncHandler.js";
import Product from "../../product/product.model.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import { ok } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";
import Settings, { DEFAULT_SETTINGS } from "../models/settings.model.js";
import { getStoreSettings, invalidate, pickKnown } from "../settings/storeSettings.js";

/**
 * How the app looks, as far as the shop chooses it. Kept with the store
 * settings, but behind the banners permission: whoever makes the home page's
 * banners may also pick the look of the product page.
 */
const router = Router();
router.use(requireAdmin);

const view = async () => {
  const [{ app }, withoutColour] = await Promise.all([
    getStoreSettings(),
    Product.countDocuments({ backdrop: null, isTest: mongoose.trusted({ $ne: true }) }),
  ]);
  return { ...app, withoutColour };
};

const patchSchema = z.object({ productPage: z.enum(["classic", "colour"]).optional() }).strict();

router.get("/", requirePerms("banners:read"), asyncHandler(async (_req, res) => ok(res, await view())));

router.patch(
  "/",
  requirePerms("banners:write"),
  validate({ body: patchSchema }),
  asyncHandler(async (req, res) => {
    const doc = (await Settings.findById("GLOBAL")) ?? (await Settings.create({ _id: "GLOBAL", ...DEFAULT_SETTINGS }));
    doc.app = pickKnown("app", { ...(doc.app ?? {}), ...req.body });
    doc.markModified("app");
    await doc.save();
    invalidate();
    await writeAudit({ req, action: "app_look.update", resource: "settings", after: req.body });
    return ok(res, await view());
  }),
);

export default router;
