import { z } from "zod";

export const listReviewsSchema = z.object({
  sort: z.enum(["newest", "highest", "lowest"]).default("newest"),
  rating: z.coerce.number().int().min(1).max(5).optional(),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(10),
});

export const submitReviewSchema = z.object({
  orderId: z.string().trim().min(1).optional().nullable(),
  rating: z.coerce.number().int().min(1).max(5),
  text: z.string().trim().min(5).max(2000),
  title: z.string().trim().max(80).optional().nullable(),
  photos: z.array(z.string().url()).max(4).optional(),
});

export const editReviewSchema = submitReviewSchema.partial().refine(
  (v) => Object.keys(v).length > 0,
  "Provide at least one field to update",
);
