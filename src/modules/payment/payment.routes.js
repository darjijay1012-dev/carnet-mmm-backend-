import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import validate from "../../middlewares/validate.middleware.js";
import * as ctl from "./payment.controller.js";
import {
  cancelPaymentSchema,
  codConfirmSchema,
  verifyPaymentSchema,
} from "./payment.validation.js";

const router = Router();
router.use(requireAuth);

router.post("/verify", validate({ body: verifyPaymentSchema }), ctl.verify);
router.post("/cod-confirm", validate({ body: codConfirmSchema }), ctl.codConfirm);
router.post("/cancel", validate({ body: cancelPaymentSchema }), ctl.cancel);
router.get("/:paymentId/refund", ctl.refundStatus);

export default router;
