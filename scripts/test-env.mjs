/**
 * Preloaded into every `npm test` process (node --import). Makes sure no test
 * ever reads the real .env — it points at the PRODUCTION database and holds
 * LIVE Razorpay keys. env.js loads dotenv from DOTENV_CONFIG_PATH, so pointing
 * that at a file that does not exist leaves only what the test itself sets.
 * Tests that already set these keep their own values.
 */
import path from "node:path";
import { fileURLToPath } from "node:url";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
process.env.DOTENV_CONFIG_PATH ??= path.join(backendRoot, ".env.does-not-exist");
process.env.NODE_ENV ??= "test";
process.env.LOG_LEVEL ??= "silent";
process.env.CRON_ENABLED ??= "false";
// Required by env.js; a port nothing listens on, so nothing can connect.
process.env.MONGO_URI ??= "mongodb://127.0.0.1:1/never-connected";
// The public origin is derived from Railway's domain in production; tests have
// neither, and Razorpay/email assertions need an absolute https URL.
process.env.PUBLIC_API_URL ??= "https://api.carnet.test";
