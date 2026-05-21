import { Router } from "express";
import { z } from "zod";
import asyncHandler from "../../utils/asyncHandler.js";
import validate from "../../middlewares/validate.middleware.js";
import { ok } from "../../utils/ApiResponse.js";
import Faq from "./faq.model.js";

const router = Router();

const querySchema = z.object({
  category: z.enum(["delivery", "orders", "payments", "returns", "account", "general"]).optional(),
});

router.get(
  "/",
  validate({ query: querySchema }),
  asyncHandler(async (req, res) => {
    const filter = { isActive: true };
    if (req.validatedQuery.category) filter.category = req.validatedQuery.category;
    const data = await Faq.find(filter).sort({ sortOrder: 1, createdAt: 1 }).lean();
    return ok(res, {
      data: data.map((f) => ({
        id: f._id,
        category: f.category,
        question: f.question,
        answer: f.answer,
      })),
    });
  }),
);

export default router;
