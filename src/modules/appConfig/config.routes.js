import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import { publicPaymentConfig } from "../admin/settings/paymentPolicy.js";
import { getStoreSettings } from "../admin/settings/storeSettings.js";
import AppConfig from "./appConfig.model.js";

const router = Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const [cfg, payments, settings] = await Promise.all([
      AppConfig.findOne({ key: "default" })
        .lean()
        .then(async (doc) => doc ?? (await AppConfig.create({ key: "default" })).toObject()),
      publicPaymentConfig(),
      getStoreSettings(),
    ]);
    const { general, shipping, app } = settings;

    // 60s, not the 5 minutes this used to cache for: an admin switching the
    // store to prepaid-only expects the app to follow within a minute, not to
    // keep taking COD orders for the rest of the cache window.
    res.setHeader("Cache-Control", "public, max-age=60");

    return ok(res, {
      minSupportedVersion: cfg.minSupportedVersion,
      forceUpdate: cfg.forceUpdate,
      // The admin panel's Maintenance Mode switch (Settings → Advanced) wins;
      // the legacy AppConfig flag still works if set directly in the DB.
      maintenance: general.maintenanceMode
        ? { active: true, message: general.maintenanceMessage }
        : cfg.maintenance,
      featureFlags: cfg.featureFlags,
      limits: {
        ...cfg.limits,
        // DEPRECATED — kept only so app builds older than the payment-policy
        // release keep working. It now mirrors the admin setting instead of the
        // stale AppConfig value it used to carry. Remove once those builds age
        // out; `payments.codMaxOrder` below is the real field.
        codLimit: payments.codMaxOrder,
        // Settings → Shipping. The guest cart prices delivery from these so its
        // totals match what the server charges after sign-in.
        // freeDeliveryAbove: 0 = free delivery is off.
        freeDeliveryAbove: shipping.freeShippingThreshold,
        deliveryFee: shipping.deliveryFee,
        deliveryChargeMode: shipping.chargeMode,
        ratePerKgInState: shipping.ratePerKgInState,
        ratePerKgOutOfState: shipping.ratePerKgOutOfState,
        weightSlabKg: shipping.weightSlabKg,
        defaultProductWeightKg: shipping.defaultProductWeightKg,
      },
      payments,
      // Which of its looks each page wears (admin: App look).
      look: { productPage: app.productPage },
      store: cfg.store,
      policies: cfg.policies,
    });
  }),
);

export default router;
