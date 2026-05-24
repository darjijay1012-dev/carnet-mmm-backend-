import { z } from "zod";

export const listSchema = z
  .object({
    tab: z.enum(["All", "Active", "Paused", "Expired"]).optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    sort: z.string().optional(),
  })
  .passthrough();

export const createSchema = z.object({
  code: z.string().trim().min(2).max(40),
  discountType: z.enum(["percentage", "flat"]),
  discountValue: z.number().positive(),
  minOrderValue: z.number().min(0).default(0),
  maxDiscount: z.number().nullable().optional(),
  usageLimit: z.number().int().positive().nullable().optional(),
  expiry: z.string(),
  active: z.boolean().default(true),
  scope: z.enum(["all", "categories", "products"]).default("all"),
  categories: z.array(z.string()).optional(),
  products: z.array(z.string()).optional(),
  title: z.string().trim().optional(),
  description: z.string().optional(),
});

export const updateSchema = createSchema.partial();

export const toggleSchema = z.object({ active: z.boolean() });
