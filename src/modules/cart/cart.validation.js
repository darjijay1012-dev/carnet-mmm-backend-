import { z } from "zod";

/** What the customer wrote: { own_1: "Ali" }. Checked against the product. */
const textsSchema = z
  .record(z.string().max(30), z.string().max(300))
  .refine((t) => Object.keys(t).length <= 10, "Too many texts")
  .optional()
  .nullable();

export const addItemSchema = z.object({
  productId: z.string().trim().min(1),
  variantId: z.string().trim().min(1).optional().nullable(),
  texts: textsSchema,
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
        texts: textsSchema,
        qty: z.coerce.number().int().min(1).max(99).default(1),
      }),
    )
    .max(100),
});
