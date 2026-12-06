import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import {
  emailOtpRequestLimiter,
  emailOtpVerifyLimiter,
} from "../../middlewares/rateLimit.middleware.js";
import {
  logoutSchema,
  refreshSchema,
  requestOtpSchema,
  resendOtpSchema,
  verifyOtpSchema,
} from "./auth.validation.js";
import * as ctl from "./auth.controller.js";

const router = Router();

// Customer auth is email OTP only. Signup verification and sign-in share these
// endpoints and differ only by `purpose`. The old password endpoints
// (/login, /password/forgot, /password/reset) are gone and answer 404.
router.post(
  "/email/request-otp",
  emailOtpRequestLimiter,
  validate({ body: requestOtpSchema }),
  ctl.requestEmailOtp,
);
router.post(
  "/email/resend-otp",
  emailOtpRequestLimiter,
  validate({ body: resendOtpSchema }),
  ctl.resendEmailOtp,
);
router.post(
  "/email/verify-otp",
  emailOtpVerifyLimiter,
  validate({ body: verifyOtpSchema }),
  ctl.verifyEmailOtp,
);

router.post("/refresh", validate({ body: refreshSchema }), ctl.refresh);
router.post("/logout", requireAuth, validate({ body: logoutSchema }), ctl.logout);
router.get("/me", requireAuth, ctl.me);

export default router;
