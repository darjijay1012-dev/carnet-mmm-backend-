import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created, noContent } from "../../utils/ApiResponse.js";
import * as svc from "./review.service.js";

export const list = asyncHandler(async (req, res) =>
  ok(res, await svc.listReviews(req.params.id, req.validatedQuery)),
);

export const submit = asyncHandler(async (req, res) =>
  created(res, await svc.submitReview(req.user.id, req.params.id, req.body)),
);

export const edit = asyncHandler(async (req, res) =>
  ok(res, await svc.editReview(req.user.id, req.params.id, req.params.reviewId, req.body)),
);

export const remove = asyncHandler(async (req, res) => {
  await svc.deleteReview(req.user.id, req.params.id, req.params.reviewId);
  return noContent(res);
});
