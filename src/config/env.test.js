import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import path from "node:path";

const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..");

/**
 * env.js calls process.exit(1) on invalid config, so each case boots a child
 * process rather than importing in-band. DOTENV_CONFIG_PATH is pointed at a
 * non-existent file so a developer's local .env cannot influence the result.
 */
const boot = (extraEnv) => {
  try {
    execFileSync(process.execPath, ["-e", "import('./src/config/env.js')"], {
      cwd: backendRoot,
      env: {
        ...process.env,
        DOTENV_CONFIG_PATH: path.join(backendRoot, ".env.does-not-exist"),
        ...extraEnv,
      },
      stdio: "pipe",
      encoding: "utf8",
    });
    return { ok: true, output: "" };
  } catch (err) {
    return { ok: false, output: `${err.stdout ?? ""}${err.stderr ?? ""}` };
  }
};

const PROD_BASE = {
  NODE_ENV: "production",
  MONGO_URI: "mongodb://localhost:27017/test",
  SMTP_HOST: "",
  SMTP_USER: "",
  SMTP_PASS: "",
};

const SMTP_OK = {
  SMTP_HOST: "smtp.gmail.com",
  SMTP_USER: "ops@example.com",
  SMTP_PASS: "app-password",
};

describe("production email-OTP configuration", () => {
  test("boots in development without SMTP credentials", () => {
    const r = boot({
      NODE_ENV: "development",
      MONGO_URI: "mongodb://localhost:27017/test",
      SMTP_HOST: "",
      SMTP_USER: "",
      SMTP_PASS: "",
    });
    assert.ok(r.ok, `expected a clean dev boot, got:\n${r.output}`);
  });

  test("REFUSES to boot in production without SMTP credentials", () => {
    const r = boot(PROD_BASE);
    assert.ok(!r.ok, "production must not start when no OTP can be delivered");
    assert.match(r.output, /SMTP_HOST/);
    assert.match(r.output, /SMTP_USER/);
    assert.match(r.output, /SMTP_PASS/);
  });

  test("REFUSES to boot in production with a partial SMTP block", () => {
    const r = boot({ ...PROD_BASE, SMTP_HOST: "smtp.gmail.com" });
    assert.ok(!r.ok, "host alone cannot authenticate a send");
    assert.match(r.output, /SMTP_USER/);
  });

  test("boots in production when SMTP is properly configured", () => {
    const r = boot({ ...PROD_BASE, ...SMTP_OK });
    assert.ok(r.ok, `expected a clean prod boot, got:\n${r.output}`);
  });
});

describe("production Razorpay keys (live money only)", () => {
  const PROD_OK = { ...PROD_BASE, ...SMTP_OK };

  test("boots with a LIVE key pair", () => {
    const r = boot({ ...PROD_OK, RAZORPAY_KEY_ID: "rzp_live_AbC123", RAZORPAY_KEY_SECRET: "s3cret" });
    assert.ok(r.ok, `expected boot with live keys, got:\n${r.output}`);
  });

  test("REFUSES to boot with a TEST key as the customer key", () => {
    const r = boot({ ...PROD_OK, RAZORPAY_KEY_ID: "rzp_test_AbC123", RAZORPAY_KEY_SECRET: "s3cret" });
    assert.ok(!r.ok, "a test key must never take real customers' orders");
    assert.match(r.output, /LIVE Razorpay key/);
  });

  test("REFUSES to boot with a key id but no secret", () => {
    const r = boot({ ...PROD_OK, RAZORPAY_KEY_ID: "rzp_live_AbC123", RAZORPAY_KEY_SECRET: "" });
    assert.ok(!r.ok);
    assert.match(r.output, /must be set together/);
  });

  test("development may use test keys", () => {
    const r = boot({
      NODE_ENV: "development",
      MONGO_URI: "mongodb://localhost:27017/test",
      RAZORPAY_KEY_ID: "rzp_test_AbC123",
      RAZORPAY_KEY_SECRET: "s3cret",
    });
    assert.ok(r.ok, r.output);
  });
});
