import { z } from "zod";

export const createSchema = z.object({
  letter: z.string().trim().min(1).max(4),
  name: z.string().trim().min(1),
  coverage: z.string().optional().default(""),
  pincodes: z.array(z.string().regex(/^\d{6}$/, "Pincode must be 6 digits")).default([]),
  deliveryDays: z.string().optional().default("1-2 days"),
  charge: z.number().min(0).default(0),
  freeAbove: z.union([z.number(), z.literal("Always Free"), z.null()]).optional(),
  color: z.string().optional(),
  active: z.boolean().optional().default(true),
  sortOrder: z.number().int().optional().default(0),
});

export const updateSchema = createSchema.partial();

export const lookupSchema = z.object({
  pincode: z.string().regex(/^\d{6}$/, "Pincode must be 6 digits"),
});
