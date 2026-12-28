import { z } from "zod";

const PINCODE = /^\d{6}$/;

/**
 * Delivery time is free text ("1-2 days", "Same day"). The admin used to send
 * a number, which the string schema rejected — a zone could never be saved.
 * A number is accepted and written out: 2 → "2 days".
 */
const deliveryDays = z.union([
  z.string().trim().min(1, "Delivery time is required").max(40, "Delivery time is too long"),
  z
    .number({ invalid_type_error: "Delivery time must be text like \"1-2 days\"" })
    .int()
    .min(0, "Delivery days can't be negative")
    .max(60, "Delivery days must be 60 or fewer")
    .transform((n) => (n === 0 ? "Same day" : `${n} day${n === 1 ? "" : "s"}`)),
]);

const money = (label) =>
  z
    .number({ invalid_type_error: `${label} must be a number`, required_error: `${label} is required` })
    .min(0, `${label} can't be negative`);

export const createSchema = z.object({
  letter: z
    .string({ required_error: "Zone letter is required" })
    .trim()
    .min(1, "Zone letter is required")
    .max(4, "Zone letter must be 4 characters or fewer"),
  name: z.string({ required_error: "Zone name is required" }).trim().min(1, "Zone name is required"),
  coverage: z.string().trim().max(300).optional().default(""),
  pincodes: z.array(z.string().trim().regex(PINCODE, "Pincode must be 6 digits")).default([]),
  deliveryDays: deliveryDays.optional().default("1-2 days"),
  charge: money("Delivery charge").default(0),
  // null = no free-delivery threshold; "Always Free" = never charged.
  freeAbove: z.union([money("Free-delivery amount"), z.literal("Always Free"), z.null()]).optional(),
  color: z.string().trim().max(20).optional(),
  active: z.boolean().optional().default(true),
  sortOrder: z.number().int().optional().default(0),
});

export const updateSchema = createSchema.partial();

export const lookupSchema = z.object({
  pincode: z.string().regex(PINCODE, "Pincode must be 6 digits"),
});
