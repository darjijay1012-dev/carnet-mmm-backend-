import { z } from "zod";

export const listSchema = z
  .object({
    agent: z.string().optional(),
    zone: z.string().optional(),
    status: z.enum(["All", "Pending", "Collected", "Failed"]).optional(),
    // Order number, customer or town.
    search: z.string().max(100).optional(),
    date: z.string().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

export const confirmSchema = z.object({
  amount: z.number().positive(),
  confirmedBy: z.string().optional(),
  note: z.string().optional().default(""),
});

export const reconcileSchema = z.object({
  date: z.string(),
  agentId: z.string(),
  physicalAmount: z.number().min(0),
  idempotencyKey: z.string().optional(),
});
