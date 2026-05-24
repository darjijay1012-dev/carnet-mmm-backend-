import { z } from "zod";

export const listSchema = z
  .object({
    method: z.enum(["All", "UPI", "Card", "COD", "Wallet"]).optional(),
    status: z.enum(["All", "Captured", "Pending", "Failed", "Refunded"]).optional(),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    sort: z.string().optional(),
  })
  .passthrough();

export const refundSchema = z.object({
  amount: z.number().positive(),
  reason: z.string().trim().min(1),
  idempotencyKey: z.string().optional(),
});
