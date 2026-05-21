import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { productsListLimiter } from "../../middlewares/rateLimit.middleware.js";
import * as ctl from "./product.controller.js";
import { listProductsSchema } from "./product.validation.js";

const router = Router();

router.get("/", productsListLimiter, validate({ query: listProductsSchema }), ctl.list);
router.get("/collections", ctl.collections);
router.get("/:id", ctl.detail);
router.get("/:id/related", ctl.related);
router.get("/:id/rating-breakdown", ctl.ratingBreakdown);

export default router;
