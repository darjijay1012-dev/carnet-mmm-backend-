import { z } from "zod";

export const sendSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(500),
    imageUrl: z.string().url().optional().nullable(),
    deepLink: z.string().optional().nullable(),
    target: z.enum(["all", "city", "inactive", "single"]),
    targetCities: z.array(z.string()).optional(),
    targetPhone: z.string().optional().nullable(),
    sendNow: z.boolean().optional().default(true),
    scheduledAt: z.string().optional().nullable(),
    idempotencyKey: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.target === "city" && !(v.targetCities && v.targetCities.length)) {
      ctx.addIssue({ code: "custom", message: "targetCities required when target='city'", path: ["targetCities"] });
    }
    if (v.target === "single" && !v.targetPhone) {
      ctx.addIssue({ code: "custom", message: "targetPhone required when target='single'", path: ["targetPhone"] });
    }
    if (!v.sendNow && !v.scheduledAt) {
      ctx.addIssue({ code: "custom", message: "scheduledAt required when sendNow=false", path: ["scheduledAt"] });
    }
  });

export const audienceSchema = z.object({
  target: z.enum(["all", "city", "inactive", "single"]),
  cities: z.string().optional(),
  phone: z.string().optional(),
});

export const listSchema = z
  .object({
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

export const scheduleSchema = z
  .object({
    title: z.string().trim().min(1).max(120),
    body: z.string().trim().min(1).max(500),
    imageUrl: z.string().url().optional().nullable(),
    deepLink: z.string().optional().nullable(),
    target: z.enum(["all", "city", "inactive", "single"]),
    targetCities: z.array(z.string()).optional(),
    targetPhone: z.string().optional().nullable(),
    scheduledAt: z.string().min(1),
    idempotencyKey: z.string().optional(),
  })
  .superRefine((v, ctx) => {
    if (v.target === "city" && !(v.targetCities && v.targetCities.length)) {
      ctx.addIssue({ code: "custom", message: "targetCities required when target='city'", path: ["targetCities"] });
    }
    if (v.target === "single" && !v.targetPhone) {
      ctx.addIssue({ code: "custom", message: "targetPhone required when target='single'", path: ["targetPhone"] });
    }
    const scheduledDate = new Date(v.scheduledAt);
    if (Number.isNaN(scheduledDate.getTime())) {
      ctx.addIssue({ code: "custom", message: "scheduledAt must be a valid ISO date", path: ["scheduledAt"] });
    } else if (scheduledDate.getTime() <= Date.now()) {
      ctx.addIssue({ code: "custom", message: "scheduledAt must be in the future", path: ["scheduledAt"] });
    }
  });
