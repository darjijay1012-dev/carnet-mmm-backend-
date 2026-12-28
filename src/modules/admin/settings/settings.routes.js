import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requireAnyPerm, requirePerms } from "../admin.middleware.js";
import * as ctl from "./settings.controller.js";
import { pincodeCheckSchema, shiprocketTestSchema, updateSettingsSchema } from "./settings.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/", requirePerms("settings:read"), ctl.get);
router.patch("/", requirePerms("settings:write"), validate({ body: updateSettingsSchema }), ctl.update);
router.post("/payments/test-razorpay", requirePerms("settings:write"), ctl.testRazorpay);
router.post("/shipping/test-shiprocket", requirePerms("settings:write"), validate({ body: shiprocketTestSchema }), ctl.testShiprocket);
router.get("/shipping/pickup-locations", requirePerms("settings:read"), ctl.shiprocketPickupLocations);
router.post("/notifications/test-smtp", requirePerms("settings:write"), ctl.testSmtp);
// Used by the Delivery Zones page too, so zone managers can check a pincode.
router.post(
  "/pincode-check",
  requireAnyPerm("settings:read", "zones:read"),
  validate({ body: pincodeCheckSchema }),
  ctl.pincodeCheck,
);

export default router;
