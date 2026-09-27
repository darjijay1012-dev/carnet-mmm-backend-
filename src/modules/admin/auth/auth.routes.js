import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin } from "../admin.middleware.js";
import * as ctl from "./auth.controller.js";
import {
  forgotPasswordSchema,
  loginSchema,
  otpRequestSchema,
  otpVerifySchema,
  refreshSchema,
  changePasswordSchema,
  resetPasswordSchema,
} from "./auth.validation.js";

const router = Router();

router.post("/login", validate({ body: loginSchema }), ctl.login);
router.post("/login/otp/request", validate({ body: otpRequestSchema }), ctl.otpRequest);
router.post("/login/otp/verify", validate({ body: otpVerifySchema }), ctl.otpVerify);
router.post("/forgot-password", validate({ body: forgotPasswordSchema }), ctl.forgotPassword);
router.post("/reset-password", validate({ body: resetPasswordSchema }), ctl.resetPassword);
router.post("/refresh", validate({ body: refreshSchema }), ctl.refresh);
router.post("/logout", requireAdmin, ctl.logout);
router.get("/me", requireAdmin, ctl.me);
router.post("/change-password", requireAdmin, validate({ body: changePasswordSchema }), ctl.changePassword);

export default router;
