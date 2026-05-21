import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import * as ctl from "./review.controller.js";
import {
  editReviewSchema,
  listReviewsSchema,
  submitReviewSchema,
} from "./review.validation.js";

const router = Router({ mergeParams: true });

router.get("/:id/reviews", validate({ query: listReviewsSchema }), ctl.list);
router.post(
  "/:id/reviews",
  requireAuth,
  validate({ body: submitReviewSchema }),
  ctl.submit,
);
router.put(
  "/:id/reviews/:reviewId",
  requireAuth,
  validate({ body: editReviewSchema }),
  ctl.edit,
);
router.delete("/:id/reviews/:reviewId", requireAuth, ctl.remove);

export default router;
