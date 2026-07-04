import { z } from "zod";

const csv = z
  .string()
  .optional()
  .transform((v) => (v ? v.split(",").map((s) => s.trim()).filter(Boolean) : undefined));

export const listProductsSchema = z.object({
  q: z.string().trim().min(1).max(120).optional(),
  category: z.string().trim().optional(),
  subcategory: z.string().trim().optional(),
  brand: csv,
  tags: csv,
  collection: z.string().trim().optional(),
  minPrice: z.coerce.number().min(0).optional(),
  maxPrice: z.coerce.number().min(0).optional(),
  rating: z.coerce.number().min(1).max(5).optional(),
  sort: z
    .enum(["relevance", "price_asc", "price_desc", "newest", "rating", "popular"])
    .default("relevance"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const productIdParamSchema = z.object({
  id: z.string().trim().min(1),
});
