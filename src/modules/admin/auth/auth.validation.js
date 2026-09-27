import { z } from "zod";

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(6).max(128),
  rememberMe: z.boolean().optional().default(false),
});

export const otpRequestSchema = z.object({
  phone: z.string().trim().min(8).max(20),
});

export const otpVerifySchema = z.object({
  phone: z.string().trim().min(8).max(20),
  otp: z.string().trim().regex(/^\d{4,8}$/),
});

export const forgotPasswordSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

export const resetPasswordSchema = z.object({
  token: z.string().trim().min(8),
  newPassword: z.string().min(8).max(128),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8, "Password must be at least 8 characters").max(128),
  // Lets the server keep this browser signed in while signing out the others.
  refreshToken: z.string().optional(),
});

export const refreshSchema = z.object({
  refreshToken: z.string().trim().min(20),
});
