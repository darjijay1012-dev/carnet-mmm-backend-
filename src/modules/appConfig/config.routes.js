import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import { publicPaymentConfig } from "../admin/settings/paymentPolicy.js";
import AppConfig from "./appConfig.model.js";

const router = Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const [cfg, payments] = await Promise.all([
      AppConfig.findOne({ key: "default" })
        .lean()
        .then(async (doc) => doc ?? (await AppConfig.create({ key: "default" })).toObject()),
      publicPaymentConfig(),
    ]);

    // 60s, not the 5 minutes this used to cache for: an admin switching the
    // store to prepaid-only expects the app to follow within a minute, not to
    // keep taking COD orders for the rest of the cache window.
    res.setHeader("Cache-Control", "public, max-age=60");

    return ok(res, {
      minSupportedVersion: cfg.minSupportedVersion,
      forceUpdate: cfg.forceUpdate,
      maintenance: cfg.maintenance,
      featureFlags: cfg.featureFlags,
      limits: {
        ...cfg.limits,
        // DEPRECATED — kept only so app builds older than the payment-policy
        // release keep working. It now mirrors the admin setting instead of the
        // stale AppConfig value it used to carry. Remove once those builds age
        // out; `payments.codMaxOrder` below is the real field.
        codLimit: payments.codMaxOrder,
      },
      payments,
      store: cfg.store,
      policies: cfg.policies,
    });
  }),
);

export default router;
