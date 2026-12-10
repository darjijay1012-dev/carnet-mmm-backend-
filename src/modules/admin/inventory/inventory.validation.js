import { z } from "zod";

export const listSchema = z
  .object({
    tab: z.enum(["All", "Low Stock", "Out of Stock", "Best Sellers"]).optional(),
    status: z.enum(["All", "In Stock", "Low Stock", "Out of Stock", "Draft", "Best Sellers"]).optional(),
    search: z.string().trim().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    sort: z.string().optional(),
  })
  .passthrough();

export const setStockSchema = z.object({
  stock: z
    .number({ required_error: "Stock is required", invalid_type_error: "Stock must be a number" })
    .int("Stock must be a whole number")
    .min(0, "Stock can't be negative"),
  reason: z.string().trim().optional().default(""),
});

export const adjustStockSchema = z.object({
  delta: z.number().int(),
  reason: z.string().trim().optional().default(""),
});

export const restockRequestSchema = z.object({
  requestedQty: z.number().int().positive(),
  note: z.string().trim().optional().default(""),
});
