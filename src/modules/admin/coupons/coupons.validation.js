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
  title: z.string().trim().optional(),
  description: z.string().optional(),
  type: z.enum(["percentage", "flat", "freeship"]),
  value: z.number().min(0),
  minOrderValue: z.number().min(0).default(0),
  maxDiscount: z.number().nullable().optional(),
  usageLimit: z.number().int().positive().nullable().optional(),
  perUserLimit: z.number().int().positive().nullable().optional(),
  startsAt: z.string().optional(),
  expiresAt: z.string(),
  active: z.boolean().default(true),
  applicableCategories: z.array(z.string()).optional(),
  applicableProducts: z.array(z.string()).optional(),
});

export const updateSchema = createSchema.partial();

export const toggleSchema = z.object({ active: z.boolean() });
