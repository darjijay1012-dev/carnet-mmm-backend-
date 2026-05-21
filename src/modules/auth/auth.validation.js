import { z } from "zod";

const e164 = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{6,14}$/, "Phone must be in E.164 format (e.g. +919876543210)");

export const sendOtpSchema = z.object({
  phone: e164,
  intent: z.enum(["login", "verify", "change_phone"]).default("login"),
});

export const verifyOtpSchema = z.object({
  phone: e164,
  otp: z.string().trim().regex(/^\d{4,8}$/, "OTP must be 4-8 digits"),
  sessionId: z.string().trim().min(1),
});

export const refreshSchema = z.object({
  refreshToken: z.string().trim().min(20),
});

export const logoutSchema = z.object({
  refreshToken: z.string().trim().min(20),
});
