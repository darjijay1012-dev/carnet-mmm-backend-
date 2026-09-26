import { z } from "zod";

const e164 = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{6,14}$/, "Phone must be in E.164 format");

export const setupProfileSchema = z.object({
  name: z.string().trim().min(2).max(80),
  phone: e164.optional(),
  pincode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Pincode must be 6 digits"),
});

// `email` is deliberately absent: it is the account identity and the only
// authentication factor, so it cannot be edited through a generic profile PATCH.
// Changing it needs its own verify-the-new-address flow.
export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    phone: e164.optional(),
    dob: z.coerce.date().optional(),
    gender: z.enum(["male", "female", "other"]).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field");

export const changePhoneSchema = z.object({
  newPhone: e164,
});

export const pushTokenSchema = z.object({
  platform: z.enum(["android", "ios"]),
  token: z.string().trim().min(10),
  appVersion: z.string().trim().max(20).optional(),
});

export const notificationPrefsSchema = z
  .object({
    orderUpdates: z.boolean().optional(),
    promotions: z.boolean().optional(),
    newArrivals: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Provide at least one preference");
