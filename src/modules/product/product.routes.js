import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { optionalAuth } from "../../middlewares/auth.middleware.js";
import { productsListLimiter } from "../../middlewares/rateLimit.middleware.js";
import * as ctl from "./product.controller.js";
import { listProductsSchema } from "./product.validation.js";

const router = Router();

router.get("/", productsListLimiter, validate({ query: listProductsSchema }), ctl.list);
// optionalAuth: a signed-in Test Mode tester also gets the test products.
router.get("/collections", optionalAuth, ctl.collections);
router.get("/:id", optionalAuth, ctl.detail);
router.get("/:id/related", ctl.related);
router.get("/:id/rating-breakdown", ctl.ratingBreakdown);

export default router;
