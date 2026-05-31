import { z } from "zod";

export const addItemSchema = z.object({
  productId: z.string().trim().min(1),
  variantId: z.string().trim().min(1).optional().nullable(),
  qty: z.coerce.number().int().min(1).max(99).default(1),
});

export const updateItemSchema = z.object({
  qty: z.coerce.number().int().min(0).max(99),
});

export const couponBodySchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .transform((s) => s.toUpperCase()),
});

export const mergeCartSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string().trim().min(1),
        variantId: z.string().trim().min(1).optional().nullable(),
        qty: z.coerce.number().int().min(1).max(99).default(1),
      }),
    )
    .max(100),
});
