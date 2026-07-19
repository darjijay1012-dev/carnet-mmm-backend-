import "dotenv/config";
import { z } from "zod";

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  PORT: z.coerce.number().int().positive().default(4000),
  API_PREFIX: z.string().default("/v1"),
  LOG_LEVEL: z.string().default("info"),

  CORS_ORIGINS: z.string().default(""),

  MONGO_URI: z.string().min(1, "MONGO_URI required"),

  REDIS_URL: z.string().optional(),
  REDIS_ENABLED: z
    .string()
    .optional()
    .transform((v) => v === "true"),

  JWT_ISSUER: z.string().default("carneth"),
  JWT_AUDIENCE: z.string().default("carnet-app"),
  JWT_ACCESS_TTL: z.coerce.number().int().positive().default(900),
  JWT_REFRESH_TTL: z.coerce.number().int().positive().default(2592000),
  JWT_PRIVATE_KEY: z.string().optional(),
  JWT_PUBLIC_KEY: z.string().optional(),
  JWT_SECRET: z.string().min(16).default("dev-only-change-me-please-1234567"),

  TWILIO_ACCOUNT_SID: z.string().optional(),
  TWILIO_AUTH_TOKEN: z.string().optional(),
  TWILIO_VERIFY_SERVICE_SID: z.string().optional(),
  // Demo/dev only: accept a fixed OTP (123456) and skip Twilio entirely.
  // Ignored when NODE_ENV=production. Never enable in prod.
  DEV_OTP_BYPASS: z
    .string()
    .optional()
    .transform((v) => v === "true"),

  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),

  SHIPROCKET_EMAIL: z.string().optional(),
  SHIPROCKET_PASSWORD: z.string().optional(),
  SHIPROCKET_WEBHOOK_SECRET: z.string().optional(),

  AWS_REGION: z.string().default("ap-south-1"),
  AWS_ACCESS_KEY_ID: z.string().optional(),
  AWS_SECRET_ACCESS_KEY: z.string().optional(),
  S3_BUCKET: z.string().optional(),
  // Private bucket, same account/endpoint/credentials as S3_BUCKET. Holds objects
  // that must never be public-read — invoices carry the customer's name, phone
  // and home address. Reached only through short-lived presigned GET URLs.
  S3_BUCKET_PRIVATE: z.string().optional(),
  // Custom S3-compatible endpoint (e.g. Cloudflare R2: https://<account_id>.r2.cloudflarestorage.com).
  // Leave unset to use real AWS S3.
  S3_ENDPOINT: z.string().optional(),
  CDN_BASE_URL: z.string().optional(),

  MAIL_FROM: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().optional(),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),

  GOOGLE_GEOCODING_API_KEY: z.string().optional(),
  SLACK_WEBHOOK_URL: z.string().optional(),
  FCM_SERVICE_ACCOUNT_JSON: z.string().optional(),
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment variables:");
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const env = parsed.data;

export const isProd = env.NODE_ENV === "production";
export const isDev = env.NODE_ENV === "development";
export const corsOrigins = env.CORS_ORIGINS
  ? env.CORS_ORIGINS.split(",").map((s) => s.trim()).filter(Boolean)
  : [];

export default env;
