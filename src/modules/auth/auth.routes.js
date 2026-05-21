import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import {
  sendOtpLimiter,
  verifyOtpLimiter,
} from "../../middlewares/rateLimit.middleware.js";
import {
  logoutSchema,
  refreshSchema,
  sendOtpSchema,
  verifyOtpSchema,
} from "./auth.validation.js";
import * as ctl from "./auth.controller.js";

const router = Router();

router.post("/send-otp", sendOtpLimiter, validate({ body: sendOtpSchema }), ctl.sendOtp);
router.post("/verify-otp", verifyOtpLimiter, validate({ body: verifyOtpSchema }), ctl.verifyOtp);
router.post("/refresh", validate({ body: refreshSchema }), ctl.refresh);
router.post("/logout", requireAuth, validate({ body: logoutSchema }), ctl.logout);
router.get("/me", requireAuth, ctl.me);

export default router;
