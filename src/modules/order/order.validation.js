import { z } from "zod";

export const quoteSchema = z.object({
  addressId: z.string().trim().min(1),
  couponCode: z.string().trim().optional().nullable(),
});

export const placeOrderSchema = z.object({
  addressId: z.string().trim().min(1),
  couponCode: z.string().trim().optional().nullable(),
  payment: z.object({
    method: z.enum(["online", "cod"]),
  }),
});

export const listOrdersSchema = z.object({
  status: z
    .enum(["all", "active", "delivered", "cancelled", "returns"])
    .default("all"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(2).max(80),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const requestReturnSchema = z.object({
  items: z
    .array(
      z.object({
        orderItemId: z.string().trim().min(1),
        qty: z.coerce.number().int().min(1),
      }),
    )
    .min(1),
  reason: z.string().trim().min(2).max(80),
  notes: z.string().trim().max(1000).optional().nullable(),
  photos: z.array(z.string().url()).max(4).optional(),
});
