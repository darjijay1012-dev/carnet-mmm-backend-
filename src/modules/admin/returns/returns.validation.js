import { z } from "zod";

// Status accepts DB codes and legacy display labels; the service normalises.
export const listSchema = z
  .object({
    status: z.string().trim().max(32).optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

export const approveSchema = z.object({
  refundAmount: z.number().positive(),
  refundMethod: z.enum(["original", "wallet", "manual"]).optional().default("original"),
});

export const rejectSchema = z.object({ reason: z.string().trim().min(1) });

export const refundSchema = z.object({
  amount: z.number().positive(),
  method: z.enum(["razorpay", "wallet", "manual"]).default("razorpay"),
  idempotencyKey: z.string().optional(),
});
