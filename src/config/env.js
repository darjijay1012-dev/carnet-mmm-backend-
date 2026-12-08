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
  // How long an admin stays signed in after logging in (seconds). Default 2
  // days: the panel keeps the session alive in the background for this long,
  // then asks for the password again.
  ADMIN_SESSION_TTL: z.coerce.number().int().positive().default(172800),
  JWT_PRIVATE_KEY: z.string().optional(),
  JWT_PUBLIC_KEY: z.string().optional(),
  JWT_SECRET: z.string().min(16).default("dev-only-change-me-please-1234567"),

  // Email OTP — the only authentication factor. There is no SMS provider and no
  // fixed demo code: a code is generated per request, hashed at rest, and
  // delivered over SMTP. The superRefine below makes a production deploy without
  // working SMTP fail at startup rather than silently locking every user out.
  EMAIL_OTP_TTL_SECONDS: z.coerce.number().int().positive().default(600),
  EMAIL_OTP_LENGTH: z.coerce.number().int().min(4).max(8).default(6),
  EMAIL_OTP_MAX_ATTEMPTS: z.coerce.number().int().positive().default(5),
  EMAIL_OTP_LOCKOUT_MINUTES: z.coerce.number().int().positive().default(15),
  EMAIL_OTP_RESEND_COOLDOWN_SECONDS: z.coerce.number().int().nonnegative().default(60),

  // Play Store review / QA sign-in is no longer configured here: test
  // accounts (fixed code, no email) are managed from admin Test Mode. The old
  // REVIEWER_EMAIL / REVIEWER_OTP variables are read once, by the boot-time
  // migration in testMode.service.js (migrateReviewerAccount), and then ignored.

  // Branding used by transactional emails. The logo must be a real file at an
  // absolute https URL — mail clients block data: URIs and inline SVG. Served
  // by this API from src/public; override if it moves to a CDN or the site.
  // Unset → derived from PUBLIC_API_URL below, so moving hosts needs no edit here.
  EMAIL_LOGO_URL: z.string().url().optional(),
  PUBLIC_SITE_URL: z.string().url().default("https://carnet-mmm-marketing.vercel.app"),
  // Public origin of THIS API, for links that leave the app (the bulk invoice
  // link in emails / WhatsApp). Unset → the origin of EMAIL_LOGO_URL, which is
  // already served by this API.
  // Unset on Railway → https://$RAILWAY_PUBLIC_DOMAIN, which Railway injects
  // into every service that has a public domain. Set it explicitly once a
  // custom domain (e.g. https://api.example.com) is attached.
  PUBLIC_API_URL: z.string().url().optional(),
  RAILWAY_PUBLIC_DOMAIN: z.string().optional(),

  // Marketing cron. Schedules are evaluated in CRON_TIMEZONE, so "10:00" means
  // 10:00 for the customer regardless of where the container runs.
  CRON_ENABLED: z
    .string()
    .optional()
    .transform((v) => v !== "false"),
  CRON_TIMEZONE: z.string().default("Asia/Kolkata"),
  PUSH_QUIET_HOURS_START: z.coerce.number().int().min(0).max(23).default(22),
  PUSH_QUIET_HOURS_END: z.coerce.number().int().min(0).max(23).default(8),
  PUSH_MAX_PER_USER_PER_DAY: z.coerce.number().int().positive().default(3),

  RAZORPAY_KEY_ID: z.string().optional(),
  RAZORPAY_KEY_SECRET: z.string().optional(),
  RAZORPAY_WEBHOOK_SECRET: z.string().optional(),
  // Optional second pair from the Razorpay dashboard's Test mode. Used only for
  // orders placed in admin Test Mode with "Razorpay Test" selected, so the
  // whole payment + refund flow can be tried with no real money while the
  // primary (live) keys keep taking real orders.
  RAZORPAY_TEST_KEY_ID: z.string().optional(),
  RAZORPAY_TEST_KEY_SECRET: z.string().optional(),
  RAZORPAY_TEST_WEBHOOK_SECRET: z.string().optional(),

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
  // Admin panel origin, for links in admin invite / password-reset emails.
  ADMIN_APP_URL: z.string().url().default("https://carnet-mmm-admin.vercel.app"),

  MAIL_FROM: z.string().optional(),
  SMTP_HOST: z.string().optional(),
  SMTP_PORT: z.coerce.number().optional(),
  // Explicit rather than inferred from `SMTP_PORT === 465`: providers differ on
  // which ports speak implicit TLS, and guessing wrong fails the handshake with
  // an error that looks nothing like a config problem.
  SMTP_SECURE: z
    .string()
    .optional()
    .transform((v) => (v === undefined ? undefined : v === "true")),
  SMTP_USER: z.string().optional(),
  SMTP_PASS: z.string().optional(),

  // HTTP email providers. These deliver over HTTPS (443) instead of SMTP, which
  // matters because most PaaS hosts — Render included — block outbound SMTP
  // ports (25/465/587) to stop spam. The block shows up as a *silent* connect
  // timeout, never a refusal, so it looks like a hung request rather than a
  // network policy. Set one of these and mail.service uses it in preference to
  // SMTP; leave both unset and it falls back to SMTP, which is fine locally.
  BREVO_API_KEY: z.string().optional(),
  RESEND_API_KEY: z.string().optional(),

  GOOGLE_GEOCODING_API_KEY: z.string().optional(),
  SLACK_WEBHOOK_URL: z.string().optional(),
  FCM_SERVICE_ACCOUNT_JSON: z.string().optional(),
}).superRefine((v, ctx) => {
  if (v.NODE_ENV !== "production") return;
  // Email OTP is the only way into an account, so production must be able to
  // actually deliver one. Without this guard `mail.service` would no-op and
  // every login would hang on an OTP screen forever.
  //
  // Any ONE working transport satisfies this: an HTTP provider, or the full
  // SMTP trio. Demanding SMTP specifically would be wrong on a host that
  // blocks SMTP outright.
  // Real money only. Every customer order is charged through RAZORPAY_KEY_ID,
  // so in production it must be a LIVE key: a test key would let customers
  // "pay" without being charged. (RAZORPAY_TEST_* is a separate pair used only
  // for admin Test Mode test products, and is never used for a real order.)
  if (v.RAZORPAY_KEY_ID && !v.RAZORPAY_KEY_ID.startsWith("rzp_live_")) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["RAZORPAY_KEY_ID"],
      message: "Production requires a LIVE Razorpay key (rzp_live_…). Test keys belong in RAZORPAY_TEST_KEY_ID.",
    });
  }
  if (Boolean(v.RAZORPAY_KEY_ID) !== Boolean(v.RAZORPAY_KEY_SECRET)) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["RAZORPAY_KEY_SECRET"],
      message: "RAZORPAY_KEY_ID and RAZORPAY_KEY_SECRET must be set together.",
    });
  }

  const hasHttpProvider = Boolean(v.BREVO_API_KEY || v.RESEND_API_KEY);
  const hasSmtp = Boolean(v.SMTP_HOST && v.SMTP_USER && v.SMTP_PASS);
  if (!hasHttpProvider && !hasSmtp) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["BREVO_API_KEY"],
      message:
        "No email transport configured. Set BREVO_API_KEY or RESEND_API_KEY " +
        "(HTTPS, works on hosts that block SMTP), or all of SMTP_HOST/SMTP_USER/" +
        "SMTP_PASS. Email OTP is the only auth factor, so production cannot start without one.",
    });
  }
});

const parsed = envSchema.safeParse(process.env);
if (!parsed.success) {
  console.error("Invalid environment variables:");
  console.error(parsed.error.flatten().fieldErrors);
  process.exit(1);
}

const env = parsed.data;

// Public origin of this API: explicit setting, else Railway's domain, else this
// machine. Everything that builds an absolute link to the API reads this one
// value, so a host or domain change is one variable, not a code change.
env.PUBLIC_API_URL = (
  env.PUBLIC_API_URL ??
  (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : `http://localhost:${env.PORT}`)
).replace(/\/+$/, "");
env.EMAIL_LOGO_URL ??= `${env.PUBLIC_API_URL}/static/email-logo.png`;
if (env.NODE_ENV === "production" && env.PUBLIC_API_URL.startsWith("http://localhost")) {
  console.warn(
    "PUBLIC_API_URL is not set and no RAILWAY_PUBLIC_DOMAIN was found: email logos and invoice links will point at localhost.",
  );
}

export const isProd = env.NODE_ENV === "production";
export const isDev = env.NODE_ENV === "development";
// Browsers send Origin with no trailing slash ("https://x.vercel.app"), so an
// entry pasted from the address bar ("https://x.vercel.app/") would never match
// and every admin request would fail CORS. Normalise entries the same way.
export const corsOrigins = env.CORS_ORIGINS
  ? env.CORS_ORIGINS.split(",")
      .map((s) => s.trim().replace(/\/+$/, ""))
      .filter(Boolean)
  : [];

export default env;
