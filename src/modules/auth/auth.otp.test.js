import { test, describe, before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Customer auth is email OTP only, and admin-managed test accounts sign in
 * with a fixed code and no email.
 *
 * Covers: no password endpoints/fields, the normal code flow, test-account
 * login (incl. first-sign-in account creation, disable/delete, resend, wrong
 * code cap), isTester for test accounts, the one-time REVIEWER_* migration,
 * the rate-limit exemption, and the four admin endpoints over HTTP.
 *
 * No network, no database: the real .env is never loaded (DOTENV_CONFIG_PATH
 * points nowhere), models are served from an in-memory store, and mail and
 * the admin guard are mocked modules.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "..", "..");
const backendRoot = path.resolve(src, "..");

process.env.DOTENV_CONFIG_PATH = path.join(backendRoot, ".env.does-not-exist");
Object.assign(process.env, {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  MONGO_URI: "mongodb://127.0.0.1:1/never-connected",
  CRON_ENABLED: "false",
});
for (const k of ["REVIEWER_EMAIL", "REVIEWER_OTP", "REVIEWER_LOGIN_ENABLED", "RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET"]) {
  delete process.env[k];
}

// ---------------------------------------------------------------------------
// Mocked side effects
// ---------------------------------------------------------------------------

const mails = [];
const audits = [];
const exportNames = (rel) =>
  [...readFileSync(path.join(src, rel), "utf8").matchAll(/^export (?:async )?(?:const|function|let|class) (\w+)/gm)].map(
    (m) => m[1],
  );
const mockModule = (rel, overrides = {}) => {
  const named = Object.fromEntries(exportNames(rel).map((n) => [n, async () => null]));
  Object.assign(named, overrides);
  mock.module(pathToFileURL(path.join(src, rel)).href, { namedExports: named, defaultExport: named });
};
mockModule("services/mail.service.js", {
  sendMail: async (m) => {
    mails.push(m);
    return { sent: true };
  },
  isMailConfigured: () => true,
});
mockModule("modules/admin/models/auditLog.model.js", { writeAudit: async (a) => audits.push(a) });
// The admin guard is covered by its own tests; here every request is a Super Admin.
mockModule("modules/admin/admin.middleware.js", {
  requireAdmin: (req, _res, next) => {
    req.admin = { id: "adm_1", email: "owner@example.test", role: "Super Admin" };
    next();
  },
  requirePerms: () => (_req, _res, next) => next(),
});

// ---------------------------------------------------------------------------
// Imports (after the mocks)
// ---------------------------------------------------------------------------

const { default: express } = await import("express");
const { default: User } = await import("../user/user.model.js");
const { default: Address } = await import("../address/address.model.js");
const { default: EmailOtp } = await import("./emailOtp.model.js");
const { default: RefreshToken } = await import("./refreshToken.model.js");
const { default: TestModeConfig } = await import("../testMode/testMode.model.js");
const { default: Order } = await import("../order/order.model.js");
const { default: Product } = await import("../product/product.model.js");
const auth = await import("./auth.service.js");
const otpService = await import("../../services/emailOtp.service.js");
const testMode = await import("../testMode/testMode.service.js");
const { requestOtpSchema } = await import("./auth.validation.js");
const { default: authRouter } = await import("./auth.routes.js");
const { default: testModeRouter } = await import("../admin/testMode/testMode.routes.js");
const { emailOtpRequestLimiter } = await import("../../middlewares/rateLimit.middleware.js");
const { default: errorHandler } = await import("../../middlewares/error.middleware.js");

// ---------------------------------------------------------------------------
// In-memory model store
// ---------------------------------------------------------------------------

const stores = [];
const getPath = (obj, p) => p.split(".").reduce((v, k) => (v == null ? undefined : v[k]), obj);
const same = (a, b) => (a ?? null) === (b ?? null) || String(a) === String(b);
const matchValue = (actual, cond) => {
  if (cond && typeof cond === "object" && !(cond instanceof Date) && Object.keys(cond).some((k) => k.startsWith("$"))) {
    return Object.entries(cond).every(([op, v]) => {
      if (op === "$in") return v.some((x) => same(actual, x));
      if (op === "$ne") return !same(actual, v);
      throw new Error(`fake store: unsupported operator ${op}`);
    });
  }
  return same(actual, cond);
};
const matches = (obj, filter = {}) => Object.entries(filter).every(([k, c]) => matchValue(getPath(obj, k), c));

class FakeQuery {
  constructor(run) { this.run = run; }
  sort() { return this; }
  limit() { return this; }
  select() { return this; }
  session() { return this; }
  lean() { this.isLean = true; return this; }
  then(ok, fail) { return Promise.resolve().then(() => this.run(this)).then(ok, fail); }
}

const installStore = (Model) => {
  const rows = new Map();
  stores.push(rows);
  const snap = (doc) => structuredClone(doc.toObject({ depopulate: true, virtuals: false, transform: false }));
  const out = (obj, q) => (obj == null ? null : q?.isLean ? structuredClone(obj) : Model.hydrate(structuredClone(obj)));
  const all = () => [...rows.values()];
  Model.prototype.save = async function save() {
    await this.validate();
    if (Model.schema.path("createdAt")) {
      if (!this.createdAt) this.createdAt = new Date();
      this.updatedAt = new Date();
    }
    rows.set(String(this._id), snap(this));
    return this;
  };
  const applyUpdate = (doc, update) => {
    for (const [k, v] of Object.entries(update.$set ?? {})) doc.set(k, v);
    for (const [k, v] of Object.entries(update.$inc ?? {})) doc.set(k, (doc.get(k) ?? 0) + v);
  };
  Model.findOne = (f) => new FakeQuery((q) => out(all().find((r) => matches(r, f)), q));
  Model.findById = (id) => new FakeQuery((q) => out(rows.get(String(id)), q));
  Model.find = (f) => new FakeQuery((q) => all().filter((r) => matches(r, f)).map((r) => out(r, q)));
  Model.exists = async (f) => Boolean(all().find((r) => matches(r, f)));
  Model.create = async (input) => {
    const docs = await Promise.all([].concat(input).map((d) => new Model(d).save()));
    return Array.isArray(input) ? docs : docs[0];
  };
  Model.deleteMany = async (f) => {
    for (const r of all().filter((x) => matches(x, f))) rows.delete(String(r._id));
    return {};
  };
  Model.deleteOne = async (f) => {
    const hit = all().find((x) => matches(x, f));
    if (hit) rows.delete(String(hit._id));
    return {};
  };
  Model.findOneAndUpdate = (f, update) =>
    new FakeQuery(async (q) => {
      const hit = all().find((r) => matches(r, f));
      if (!hit) return null;
      const doc = Model.hydrate(structuredClone(hit));
      applyUpdate(doc, update);
      await doc.save();
      return out(rows.get(String(doc._id)), q);
    });
  Model.updateOne = async (f, update) => {
    const hit = all().find((r) => matches(r, f));
    if (!hit) return { matchedCount: 0 };
    const doc = Model.hydrate(structuredClone(hit));
    applyUpdate(doc, update);
    await doc.save();
    return { matchedCount: 1 };
  };
  return rows;
};

installStore(User);
installStore(Address);
const otpRows = installStore(EmailOtp);
installStore(RefreshToken);
const cfgRows = installStore(TestModeConfig);
installStore(Order);
installStore(Product);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

const codeFromMail = (m) => m.subject.match(/^(\d{4,8})/)?.[1];
const enableTestMode = async (enabled = true) => {
  const doc = (await TestModeConfig.findById("GLOBAL")) ?? new TestModeConfig({ _id: "GLOBAL" });
  doc.enabled = enabled;
  await doc.save();
  testMode.invalidateTestMode();
};
const makeUser = (email, extra = {}) =>
  User.create({ email, emailVerified: true, name: "Asha", phone: "+919876543210", ...extra });

let server;
let baseUrl;
const http = async (method, url, body) => {
  const res = await fetch(`${baseUrl}${url}`, {
    method,
    headers: { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let parsed = null;
  try { parsed = text ? JSON.parse(text) : null; } catch { parsed = text; }
  return { status: res.status, body: parsed };
};

before(async () => {
  const app = express();
  app.use(express.json());
  app.use("/v1/auth", authRouter);
  app.use("/v1/admin/test-mode", testModeRouter);
  app.post("/limited", emailOtpRequestLimiter, (_req, res) => res.json({ ok: true }));
  app.use(errorHandler);
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.closeAllConnections();
  server?.close();
});
beforeEach(() => {
  for (const rows of stores) rows.clear();
  mails.length = 0;
  audits.length = 0;
  testMode.invalidateTestMode();
  otpService.__resetTestAccountFailures();
});

// ===========================================================================

describe("A. Email OTP is the only customer sign-in", () => {
  test("A.1 password endpoints are gone (404) and admin auth is untouched", async () => {
    const paths = authRouter.stack.map((l) => l.route?.path).filter(Boolean);
    assert.deepEqual(
      paths.sort(),
      ["/email/request-otp", "/email/resend-otp", "/email/verify-otp", "/logout", "/me", "/refresh"].sort(),
    );
    for (const url of ["/v1/auth/login", "/v1/auth/password/forgot", "/v1/auth/password/reset"]) {
      const r = await http("POST", url, { email: "a@example.test", password: "secret123" });
      assert.equal(r.status, 404, url);
    }
    assert.equal(typeof auth.loginWithPassword, "undefined");
    assert.equal(typeof auth.resetPassword, "undefined");
  });

  test("A.2 a password sent by an old app at signup is stripped, never stored", async () => {
    const parsed = requestOtpSchema.parse({
      email: "New@Example.test",
      purpose: "signup",
      profile: { name: "Ravi", phone: "+919800000000" },
      password: "secret123",
    });
    assert.equal(parsed.password, undefined);
    assert.equal(parsed.email, "new@example.test");
  });

  test("A.3 signup by code creates the account with name + mobile; no password hash", async () => {
    const s = await auth.requestEmailOtp({
      email: "ravi@example.test",
      purpose: "signup",
      profile: { name: "Ravi", phone: "+919800000000" },
    });
    assert.deepEqual(Object.keys(s).sort(), ["expiresIn", "maskedEmail", "purpose", "resendAfter", "sessionId"]);
    assert.equal(mails.length, 1);
    const out = await auth.verifyEmailOtp({ sessionId: s.sessionId, email: "ravi@example.test", otp: codeFromMail(mails[0]) });
    assert.equal(out.isNewUser, true);
    assert.equal(out.user.name, "Ravi");
    assert.equal(out.user.phone, "+919800000000");
    assert.ok(out.tokens.accessToken && out.tokens.refreshToken);
    const stored = await User.findByEmail("ravi@example.test").lean();
    assert.equal(stored.passwordHash ?? null, null);
  });

  test("A.4 login by code works; wrong code is refused with attempts remaining", async () => {
    await makeUser("asha@example.test");
    const s = await auth.requestEmailOtp({ email: "asha@example.test", purpose: "login" });
    await assert.rejects(
      auth.verifyEmailOtp({ sessionId: s.sessionId, email: "asha@example.test", otp: "000000" === codeFromMail(mails[0]) ? "111111" : "000000" }),
      { code: "INVALID_OTP" },
    );
    const out = await auth.verifyEmailOtp({ sessionId: s.sessionId, email: "asha@example.test", otp: codeFromMail(mails[0]) });
    assert.equal(out.isNewUser, false);
  });

  test("A.5 login for an unknown email is refused before any mail", async () => {
    await assert.rejects(auth.requestEmailOtp({ email: "nobody@example.test", purpose: "login" }), {
      code: "ACCOUNT_NOT_FOUND",
    });
    assert.equal(mails.length, 0);
  });
});

describe("B. Admin-managed test accounts", () => {
  test("B.1 code is stored hashed; sign-in sends no email and creates the account on first use", async () => {
    await testMode.addTestAccount({ email: "QA@Carnet.test", code: "4321" });
    const doc = cfgRows.get("GLOBAL");
    assert.equal(doc.testAccounts[0].email, "qa@carnet.test");
    assert.notEqual(doc.testAccounts[0].codeHash, "4321");
    assert.ok(doc.testAccounts[0].codeHash.startsWith("$argon2"));

    const s = await auth.requestEmailOtp({ email: "qa@carnet.test", purpose: "login" });
    assert.equal(mails.length, 0, "no email for a test account");
    assert.equal(s.purpose, "login");
    assert.ok(s.sessionId && s.maskedEmail);

    await assert.rejects(auth.verifyEmailOtp({ sessionId: s.sessionId, email: "qa@carnet.test", otp: "1234" }), {
      code: "INVALID_OTP",
    });
    const out = await auth.verifyEmailOtp({ sessionId: s.sessionId, email: "qa@carnet.test", otp: "4321" });
    assert.equal(out.isNewUser, true);
    assert.equal(out.user.email, "qa@carnet.test");
    assert.ok(out.tokens.accessToken);
    assert.ok(await Address.exists({ userId: out.user.id ?? out.user._id }), "default address for checkout");
    assert.ok(cfgRows.get("GLOBAL").testAccounts[0].lastUsedAt, "last sign-in recorded");

    // Second sign-in: same account, not new.
    const s2 = await auth.requestEmailOtp({ email: "qa@carnet.test", purpose: "login" });
    const again = await auth.verifyEmailOtp({ sessionId: s2.sessionId, email: "qa@carnet.test", otp: "4321" });
    assert.equal(again.isNewUser, false);
  });

  test("B.2 an existing customer made a test account signs in with the fixed code", async () => {
    await makeUser("asha@example.test");
    await testMode.addTestAccount({ email: "asha@example.test", code: "87654321" });
    const s = await auth.requestEmailOtp({ email: "asha@example.test", purpose: "login" });
    assert.equal(mails.length, 0);
    const out = await auth.verifyEmailOtp({ sessionId: s.sessionId, email: "asha@example.test", otp: "87654321" });
    assert.equal(out.user.name, "Asha");
  });

  test("B.3 disabled test account = normal customer again (email code, no fixed code)", async () => {
    await makeUser("asha@example.test");
    await testMode.addTestAccount({ email: "asha@example.test", code: "4321", enabled: false });
    const s = await auth.requestEmailOtp({ email: "asha@example.test", purpose: "login" });
    assert.equal(mails.length, 1, "a real code is emailed");
    await assert.rejects(auth.verifyEmailOtp({ sessionId: s.sessionId, email: "asha@example.test", otp: "4321" }), {
      code: "INVALID_OTP",
    });
    // And a disabled test account without a customer account cannot sign in.
    await testMode.addTestAccount({ email: "ghost@carnet.test", code: "4321", enabled: false });
    await assert.rejects(auth.requestEmailOtp({ email: "ghost@carnet.test", purpose: "login" }), {
      code: "ACCOUNT_NOT_FOUND",
    });
  });

  test("B.4 disabling or deleting after the code was requested voids it", async () => {
    await testMode.addTestAccount({ email: "qa@carnet.test", code: "4321" });
    const s = await auth.requestEmailOtp({ email: "qa@carnet.test", purpose: "login" });
    await testMode.updateTestAccount("qa@carnet.test", { enabled: false });
    await assert.rejects(auth.verifyEmailOtp({ sessionId: s.sessionId, email: "qa@carnet.test", otp: "4321" }), {
      code: "INVALID_OTP",
    });
    await testMode.updateTestAccount("qa@carnet.test", { enabled: true, code: "9999" });
    const s2 = await auth.requestEmailOtp({ email: "qa@carnet.test", purpose: "login" });
    await assert.rejects(auth.verifyEmailOtp({ sessionId: s2.sessionId, email: "qa@carnet.test", otp: "4321" }), {
      code: "INVALID_OTP",
    }, "old code no longer works after a change");
    await testMode.removeTestAccount("qa@carnet.test");
    await assert.rejects(auth.verifyEmailOtp({ sessionId: s2.sessionId, email: "qa@carnet.test", otp: "9999" }), {
      code: "INVALID_OTP",
    });
  });

  test("B.5 resend has no cooldown and sends nothing for a test account", async () => {
    await testMode.addTestAccount({ email: "qa@carnet.test", code: "4321" });
    const s = await auth.requestEmailOtp({ email: "qa@carnet.test", purpose: "login" });
    const r = await auth.resendEmailOtp({ sessionId: s.sessionId });
    assert.equal(r.sessionId, s.sessionId);
    assert.equal(mails.length, 0);
    const out = await auth.verifyEmailOtp({ sessionId: s.sessionId, email: "qa@carnet.test", otp: "4321" });
    assert.ok(out.tokens.accessToken);
  });

  test("B.6 wrong fixed codes are capped (no unlimited guessing)", async () => {
    await testMode.addTestAccount({ email: "qa@carnet.test", code: "4321" });
    let locked = false;
    for (let i = 0; i < 31 && !locked; i += 1) {
      // Fresh session each time, like a guesser would use.
      // eslint-disable-next-line no-await-in-loop
      const s = await auth.requestEmailOtp({ email: "qa@carnet.test", purpose: "login" });
      try {
        // eslint-disable-next-line no-await-in-loop
        await auth.verifyEmailOtp({ sessionId: s.sessionId, email: "qa@carnet.test", otp: String(1000 + i) });
      } catch (err) {
        if (err.code === "MAX_ATTEMPTS_EXCEEDED") locked = true;
      }
    }
    assert.ok(locked, "locked after 30 wrong codes");
    const s = await auth.requestEmailOtp({ email: "qa@carnet.test", purpose: "login" });
    await assert.rejects(auth.verifyEmailOtp({ sessionId: s.sessionId, email: "qa@carnet.test", otp: "4321" }), {
      code: "MAX_ATTEMPTS_EXCEEDED",
    });
  });

  test("B.7 signup on a test-account email skips the email and accepts the fixed code", async () => {
    await testMode.addTestAccount({ email: "qa2@carnet.test", code: "2468" });
    const s = await auth.requestEmailOtp({
      email: "qa2@carnet.test",
      purpose: "signup",
      profile: { name: "QA Two", phone: "+919811111111" },
    });
    assert.equal(mails.length, 0);
    const out = await auth.verifyEmailOtp({ sessionId: s.sessionId, email: "qa2@carnet.test", otp: "2468" });
    assert.equal(out.isNewUser, true);
    assert.equal(out.user.name, "QA Two");
    assert.equal(mails.length, 0, "no welcome mail to a test inbox");
  });

  test("B.8 enabled test accounts are testers while Test Mode is on, and only then", async () => {
    await testMode.addTestAccount({ email: "qa@carnet.test", code: "4321" });
    await testMode.addTestAccount({ email: "off@carnet.test", code: "4321", enabled: false });
    assert.equal(await testMode.isTester({ email: "qa@carnet.test" }), false, "Test Mode off");
    await enableTestMode(true);
    assert.equal(await testMode.isTester({ email: "QA@carnet.test" }), true);
    assert.equal(await testMode.isTester({ email: "off@carnet.test" }), false, "disabled account");
    assert.equal(await testMode.isTester({ email: "someone@example.test" }), false);
  });

  test("B.9 codes must be 4–8 digits; duplicates refused", async () => {
    await assert.rejects(testMode.addTestAccount({ email: "a@carnet.test", code: "12" }), { code: "VALIDATION_ERROR" });
    await assert.rejects(testMode.addTestAccount({ email: "a@carnet.test", code: "123456789" }), { code: "VALIDATION_ERROR" });
    await assert.rejects(testMode.addTestAccount({ email: "a@carnet.test", code: "12ab" }), { code: "VALIDATION_ERROR" });
    await testMode.addTestAccount({ email: "a@carnet.test", code: "1234" });
    await assert.rejects(testMode.addTestAccount({ email: "A@carnet.test", code: "5678" }), { code: "TEST_ACCOUNT_EXISTS" });
  });
});

describe("C. One-time migration of the old REVIEWER_* login", () => {
  test("C.1 seeds testing@carnet.com / 123456 by default, once", async () => {
    const r = await testMode.migrateReviewerAccount({});
    assert.deepEqual(r, { migrated: true, email: "testing@carnet.com" });
    const s = await auth.requestEmailOtp({ email: "testing@carnet.com", purpose: "login" });
    assert.equal(mails.length, 0);
    const out = await auth.verifyEmailOtp({ sessionId: s.sessionId, email: "testing@carnet.com", otp: "123456" });
    assert.ok(out.tokens.accessToken, "Play review login keeps working");

    assert.equal((await testMode.migrateReviewerAccount({})).reason, "already_seeded");
    assert.equal(cfgRows.get("GLOBAL").testAccounts.length, 1);
  });

  test("C.2 uses REVIEWER_EMAIL / REVIEWER_OTP when set; never re-seeds after deletion", async () => {
    const r = await testMode.migrateReviewerAccount({ REVIEWER_EMAIL: "Review@Store.test", REVIEWER_OTP: "8642" });
    assert.equal(r.email, "review@store.test");
    assert.equal(await testMode.verifyTestAccountCode("review@store.test", "8642"), true);
    await testMode.removeTestAccount("review@store.test");
    assert.equal((await testMode.migrateReviewerAccount({ REVIEWER_EMAIL: "x@store.test" })).migrated, false);
    assert.equal(cfgRows.get("GLOBAL").testAccounts.length, 0);
  });

  test("C.3 REVIEWER_LOGIN_ENABLED=false seeds nothing; existing accounts are left alone", async () => {
    assert.equal((await testMode.migrateReviewerAccount({ REVIEWER_LOGIN_ENABLED: "false" })).migrated, false);
    assert.equal(cfgRows.get("GLOBAL"), undefined);
    await testMode.addTestAccount({ email: "qa@carnet.test", code: "4321" });
    const r = await testMode.migrateReviewerAccount({});
    assert.equal(r.reason, "accounts_exist");
    assert.deepEqual(cfgRows.get("GLOBAL").testAccounts.map((a) => a.email), ["qa@carnet.test"]);
  });

  test("C.4 the env schema no longer knows REVIEWER_*", async () => {
    const { default: env } = await import("../../config/env.js");
    assert.equal("REVIEWER_EMAIL" in env, false);
    assert.equal("REVIEWER_OTP" in env, false);
  });
});

describe("D. Rate limits and admin endpoints", () => {
  test("D.1 OTP request limiter exempts enabled test accounts only", async () => {
    await testMode.addTestAccount({ email: "qa@carnet.test", code: "4321" });
    for (let i = 0; i < 7; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      assert.equal((await http("POST", "/limited", { email: "qa@carnet.test" })).status, 200);
    }
    const statuses = [];
    for (let i = 0; i < 6; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      statuses.push((await http("POST", "/limited", { email: "limited-user@example.test" })).status);
    }
    assert.deepEqual(statuses, [200, 200, 200, 200, 200, 429]);
  });

  test("D.2 POST/PATCH/DELETE /admin/test-mode/accounts answer with the full payload, never a code", async () => {
    await makeUser("asha@example.test");
    let r = await http("POST", "/v1/admin/test-mode/accounts", { email: "Asha@Example.test", code: "135790" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.success, true);
    const d = r.body.data;
    for (const k of ["enabled", "gateway", "testers", "gateways", "products", "recentOrders", "testAccounts"]) {
      assert.ok(k in d, `payload keeps ${k}`);
    }
    assert.deepEqual(d.testAccounts, [{ email: "asha@example.test", enabled: true, hasAccount: true, lastUsedAt: null }]);
    assert.ok(!JSON.stringify(r.body).includes("135790"), "code never returned");
    assert.ok(!JSON.stringify(r.body).includes("argon2"), "hash never returned");

    r = await http("POST", "/v1/admin/test-mode/accounts", { email: "new@carnet.test", code: "1357", enabled: false });
    assert.equal(r.body.data.testAccounts.find((a) => a.email === "new@carnet.test").hasAccount, false);
    assert.equal(r.body.data.testAccounts.find((a) => a.email === "new@carnet.test").enabled, false);

    r = await http("POST", "/v1/admin/test-mode/accounts", { email: "bad@carnet.test", code: "12" });
    assert.equal(r.status, 400);

    r = await http("PATCH", `/v1/admin/test-mode/accounts/${encodeURIComponent("new@carnet.test")}`, { enabled: true, code: "2468" });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.testAccounts.find((a) => a.email === "new@carnet.test").enabled, true);
    assert.equal(await testMode.verifyTestAccountCode("new@carnet.test", "2468"), true);
    assert.ok(!JSON.stringify(audits.map((a) => [a.before, a.after])).includes("2468"), "audit log never holds the code");

    r = await http("PATCH", "/v1/admin/test-mode/accounts/missing@carnet.test", { enabled: false });
    assert.equal(r.status, 404);

    r = await http("DELETE", "/v1/admin/test-mode/accounts/new@carnet.test");
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.data.testAccounts.map((a) => a.email), ["asha@example.test"]);

    r = await http("GET", "/v1/admin/test-mode");
    assert.equal(r.body.success, true);
    assert.equal(r.body.data.testAccounts.length, 1);
    assert.deepEqual(
      audits.map((a) => a.action),
      ["test_mode.account_add", "test_mode.account_add", "test_mode.account_update", "test_mode.account_remove"],
    );
  });
});
