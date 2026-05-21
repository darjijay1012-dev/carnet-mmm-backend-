import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import validate from "../../middlewares/validate.middleware.js";
import { couponBodySchema } from "../cart/cart.validation.js";
import * as ctl from "./coupon.controller.js";

const router = Router();
router.use(requireAuth);

router.get("/available", ctl.available);
router.post("/validate", validate({ body: couponBodySchema }), ctl.validate);

export default router;
