import { z } from "zod";

const email = z
  .string()
  .trim()
  .toLowerCase()
  .email("Enter a valid email address")
  .max(200);

// Still E.164 — the format did not change, only what the number is FOR. It is a
// delivery/contact detail now, not a credential.
const e164 = z
  .string()
  .trim()
  .regex(/^\+[1-9]\d{6,14}$/, "Phone must be in E.164 format (e.g. +919876543210)");

const signupProfile = z.object({
  name: z.string().trim().min(2, "Name is too short").max(60),
  phone: e164,
});

/**
 * Customer auth is email OTP only: there is no password at signup or sign-in.
 * An older app build that still sends `password` has it stripped here (zod
 * drops unknown keys), so it is never stored and never rejected.
 */
export const requestOtpSchema = z
  .object({
    email,
    purpose: z.enum(["login", "signup"]).default("login"),
    profile: signupProfile.optional(),
  })
  .superRefine((v, ctx) => {
    // Signup collects name + phone up front so a verified code can create a
    // complete account in one step. Login must not accept them — silently
    // overwriting a returning user's profile from an unauthenticated request
    // would be an account-takeover primitive.
    if (v.purpose === "signup" && !v.profile) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["profile"],
        message: "Name and mobile number are required to sign up",
      });
    }
    if (v.purpose === "login" && v.profile) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["profile"],
        message: "profile is not accepted when signing in",
      });
    }
  });

export const resendOtpSchema = z.object({
  sessionId: z.string().trim().min(1),
});

export const verifyOtpSchema = z.object({
  sessionId: z.string().trim().min(1),
  email,
  otp: z.string().trim().regex(/^\d{4,8}$/, "Enter the code from your email"),
});

export const refreshSchema = z.object({
  refreshToken: z.string().trim().min(20),
});

export const logoutSchema = z.object({
  refreshToken: z.string().trim().min(20),
  // The device's FCM token, detached from this account on logout so the next
  // person to sign in on the phone never receives the previous account's pushes.
  pushToken: z.string().trim().min(10).max(4096).optional(),
});
