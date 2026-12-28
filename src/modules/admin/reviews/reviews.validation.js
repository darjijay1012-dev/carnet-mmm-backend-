import { z } from "zod";

export const listSchema = z
  .object({
    status: z.enum(["All", "Pending", "Approved", "Rejected", "Flagged"]).optional(),
    rating: z.union([z.literal("All"), z.coerce.number().int().min(1).max(5)]).optional(),
    productId: z.string().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    sort: z.string().optional(),
  })
  .passthrough();

// The admin's Reject / Flag buttons have no reason field, so a reason is
// optional (it used to be required, and every click failed with "Required").
export const rejectSchema = z.object({ reason: z.string().trim().max(500).optional().default("Rejected by admin") });
export const flagSchema = z.object({ reason: z.string().trim().max(500).optional().default("Flagged by admin") });
export const replySchema = z.object({ text: z.string().trim().min(1).max(2000) });
