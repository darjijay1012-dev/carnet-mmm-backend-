import { z } from "zod";

const sectionPatch = z.record(z.any());

export const updateSettingsSchema = z
  .object({
    general: sectionPatch.optional(),
    payments: sectionPatch.optional(),
    shipping: sectionPatch.optional(),
    notifications: sectionPatch.optional(),
    tax: sectionPatch.optional(),
    advanced: sectionPatch.optional(),
  })
  .refine((v) => Object.values(v).some((s) => s !== undefined), "at least one section is required");

export const pincodeCheckSchema = z.object({
  pincode: z.string().regex(/^\d{6}$/, "pincode must be 6 digits"),
});
