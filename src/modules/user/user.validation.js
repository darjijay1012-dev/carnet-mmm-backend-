import { z } from "zod";

const e164 = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{6,14}$/, "Phone must be in E.164 format");

export const setupProfileSchema = z.object({
  name: z.string().trim().min(2).max(80),
  email: z.string().trim().toLowerCase().email().optional().nullable(),
  pincode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Pincode must be 6 digits"),
});

export const updateProfileSchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    email: z.string().trim().toLowerCase().email().optional().nullable(),
    dob: z.coerce.date().optional(),
    gender: z.enum(["male", "female", "other"]).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, "Provide at least one field");

export const changePhoneSchema = z.object({
  newPhone: e164,
  otp: z.string().regex(/^\d{4,8}$/),
  sessionId: z.string().trim().min(1),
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
