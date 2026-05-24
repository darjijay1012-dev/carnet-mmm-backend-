import { Router } from "express";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import AppConfig from "./appConfig.model.js";

const router = Router();

router.get(
  "/",
  asyncHandler(async (_req, res) => {
    const cfg =
      (await AppConfig.findOne({ key: "default" }).lean()) ?? (await AppConfig.create({ key: "default" })).toObject();
    res.setHeader("Cache-Control", "public, max-age=300");
    return ok(res, {
      minSupportedVersion: cfg.minSupportedVersion,
      forceUpdate: cfg.forceUpdate,
      maintenance: cfg.maintenance,
      featureFlags: cfg.featureFlags,
      limits: cfg.limits,
      store: cfg.store,
      policies: cfg.policies,
    });
  }),
);

export default router;
