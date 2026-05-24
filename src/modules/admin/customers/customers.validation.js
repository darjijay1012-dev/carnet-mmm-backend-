import { z } from "zod";

export const listSchema = z
  .object({
    city: z.string().optional(),
    status: z.enum(["All", "Active", "Blocked"]).optional(),
    search: z.string().trim().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    sort: z.string().optional(),
  })
  .passthrough();

export const statusSchema = z.object({
  status: z.enum(["Active", "Blocked"]),
  reason: z.string().trim().optional().default(""),
});
