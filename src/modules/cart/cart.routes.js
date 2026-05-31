import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import * as ctl from "./cart.controller.js";
import {
  addItemSchema,
  couponBodySchema,
  mergeCartSchema,
  updateItemSchema,
} from "./cart.validation.js";

const router = Router();
router.use(requireAuth);

router.get("/", ctl.getCart);
router.delete("/", ctl.clear);

router.post("/items", validate({ body: addItemSchema }), ctl.addItem);
router.patch("/items/:itemId", validate({ body: updateItemSchema }), ctl.updateItem);
router.delete("/items/:itemId", ctl.removeItem);

router.post("/coupon", validate({ body: couponBodySchema }), ctl.applyCoupon);
router.delete("/coupon", ctl.removeCoupon);

// Merges a list of guest-cart items (from the device) on first sign-in.
router.post("/merge", validate({ body: mergeCartSchema }), ctl.merge);

export default router;
