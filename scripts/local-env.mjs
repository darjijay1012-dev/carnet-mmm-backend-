/**
 * Local development, kept completely apart from production.
 *
 * Preloaded by the `*:local` npm scripts (node --import). The real `.env`
 * points at the PRODUCTION database and holds LIVE Razorpay keys, so it is
 * never read here. Everything comes from the defaults below, plus an optional
 * `.env.local` (gitignored) for your own changes.
 *
 * Nothing leaves this computer: no email, push, Slack or courier credentials
 * are set, and cron jobs are off. If MONGO_URI is not on this computer, or a
 * live Razorpay key shows up, the process stops before connecting to anything.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";
import dotenv from "dotenv";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// Whatever the shell happens to have set must not leak in either.
const OURS =
  /^(MONGO_URI|PORT|API_PREFIX|NODE_ENV|LOG_LEVEL|CORS_ORIGINS|REDIS_|JWT_|EMAIL_|CRON_|PUSH_|RAZORPAY_|SHIPROCKET_|AWS_|S3_|CDN_|MAIL_|SMTP_|BREVO_|RESEND_|GOOGLE_|SLACK_|FCM_|PUBLIC_|ADMIN_|REVIEWER_)/;
for (const name of Object.keys(process.env)) if (OURS.test(name)) delete process.env[name];

// env.js reads this instead of `.env`.
process.env.DOTENV_CONFIG_PATH = path.join(backendRoot, ".env.local");
dotenv.config({ path: process.env.DOTENV_CONFIG_PATH, quiet: true });

const FILES_PORT = process.env.LOCAL_FILES_PORT ?? "4001";
const defaults = {
  NODE_ENV: "development",
  PORT: "4000",
  LOG_LEVEL: "info",
  MONGO_URI: "mongodb://127.0.0.1:27017/carnet_local",
  CRON_ENABLED: "false",
  JWT_SECRET: "local-development-only-secret-0001",
  // Payments: a stand-in for Razorpay runs inside `npm run dev:local`. Put a
  // rzp_test_ pair in .env.local to use Razorpay's own test mode instead.
  RAZORPAY_KEY_ID: "rzp_test_local",
  RAZORPAY_KEY_SECRET: "local_razorpay_secret",
  RAZORPAY_WEBHOOK_SECRET: "local_webhook_secret",
  // Photo uploads: a folder on this computer behind an S3-shaped endpoint
  // (scripts/dev-local.mjs), not the production bucket.
  LOCAL_FILES_PORT: FILES_PORT,
  AWS_REGION: "auto",
  AWS_ACCESS_KEY_ID: "local",
  AWS_SECRET_ACCESS_KEY: "local",
  S3_BUCKET: "carnet-local",
  S3_BUCKET_PRIVATE: "carnet-local-private",
  S3_ENDPOINT: `http://localhost:${FILES_PORT}`,
  CDN_BASE_URL: `http://localhost:${FILES_PORT}/carnet-local`,
};
for (const [name, value] of Object.entries(defaults)) process.env[name] ??= value;

const LOCAL_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const stop = (why) => {
  console.error(`\nLocal mode stopped: ${why}\nNothing was connected to. Check .env.local.\n`);
  process.exit(1);
};

const hosts = (/^mongodb:\/\/(?:[^@/]*@)?([^/?]+)/.exec(process.env.MONGO_URI)?.[1] ?? "").split(",").filter(Boolean);
if (!hosts.length || !hosts.every((h) => LOCAL_HOSTS.has(h.replace(/:\d+$/, "")))) {
  stop("MONGO_URI is not a database on this computer.");
}
for (const name of ["RAZORPAY_KEY_ID", "RAZORPAY_TEST_KEY_ID"]) {
  if (process.env[name] && !process.env[name].startsWith("rzp_test_")) stop(`${name} is not a Razorpay test key.`);
}
if (process.env.NODE_ENV === "production") stop("NODE_ENV is production.");
