import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import {
  emailOtpRequestLimiter,
  emailOtpVerifyLimiter,
  passwordLoginLimiter,
} from "../../middlewares/rateLimit.middleware.js";
import {
  forgotPasswordSchema,
  loginSchema,
  logoutSchema,
  refreshSchema,
  requestOtpSchema,
  resendOtpSchema,
  resetPasswordSchema,
  verifyOtpSchema,
} from "./auth.validation.js";
import * as ctl from "./auth.controller.js";

const router = Router();

// Email codes: signup verification and code-based sign-in share these
// endpoints and differ only by `purpose`.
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

// Email + password sign-in, and the code-backed "Forgot password" flow.
// Reset codes are resent through /email/resend-otp with their sessionId.
router.post("/login", passwordLoginLimiter, validate({ body: loginSchema }), ctl.login);
router.post(
  "/password/forgot",
  emailOtpRequestLimiter,
  validate({ body: forgotPasswordSchema }),
  ctl.forgotPassword,
);
router.post(
  "/password/reset",
  emailOtpVerifyLimiter,
  validate({ body: resetPasswordSchema }),
  ctl.resetPassword,
);

router.post("/refresh", validate({ body: refreshSchema }), ctl.refresh);
router.post("/logout", requireAuth, validate({ body: logoutSchema }), ctl.logout);
router.get("/me", requireAuth, ctl.me);

export default router;
