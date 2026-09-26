import { z } from "zod";

export const updateJobSchema = z
  .object({
    enabled: z.boolean().optional(),
    // Empty string clears the override and restores the job's built-in schedule.
    // The expression itself is validated against node-cron in the service,
    // because a regex that accepts every valid cron form is worse than useless.
    schedule: z.string().trim().max(120).optional(),
    params: z.record(z.union([z.string(), z.number(), z.boolean(), z.array(z.number())])).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field");

export const listRunsSchema = z.object({
  jobKey: z.string().trim().max(60).optional(),
  status: z.enum(["running", "ok", "failed", "skipped"]).optional(),
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
});
