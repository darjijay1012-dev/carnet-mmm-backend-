import argon2 from "argon2";
import mongoose from "mongoose";
import env from "../../config/env.js";
import logger from "../../config/logger.js";
import ApiError from "../../utils/ApiError.js";
import Product from "../product/product.model.js";
import User from "../user/user.model.js";
import Address from "../address/address.model.js";
import { isTestGatewayConfigured } from "../../services/razorpay.service.js";
import TestModeConfig from "./testMode.model.js";

/**
 * Admin Test Mode: real end-to-end orders on the real app and backend, without
 * touching anything a customer sees.
 *
 *  - Test products (₹10, ₹20) are stored with isActive:false + isTest:true.
 *    Every public catalogue query already filters on isActive, so they never
 *    appear in listings, search, feeds, campaigns or crons. Only accounts on
 *    the tester list get them — at the front of the home "Best Sellers" row,
 *    on the product page, in the cart and at checkout.
 *  - An order made of test products is a test order: free delivery, never
 *    booked on Shiprocket, left out of revenue figures, and (by default) paid
 *    through Razorpay's test keys so no real money moves.
 *  - A test product can't share a cart with a real one.
 */

const TTL_MS = 10 * 1000;
let cache = { at: 0, value: null };

const DEFAULTS = { enabled: false, testerEmails: [], gateway: "test", testAccounts: [] };

export const invalidateTestMode = () => {
  cache = { at: 0, value: null };
};

export const getTestMode = async () => {
  if (cache.value && Date.now() - cache.at < TTL_MS) return cache.value;
  try {
    const doc = await TestModeConfig.findById("GLOBAL").lean();
    cache = { at: Date.now(), value: { ...DEFAULTS, ...(doc ?? {}) } };
  } catch (err) {
    logger.warn({ err }, "test mode config read failed; treating test mode as off");
    return cache.value ?? DEFAULTS;
  }
  return cache.value;
};

const normEmail = (e) => String(e ?? "").trim().toLowerCase();

/** Lower-cased emails of the enabled fixed-code test accounts. */
const enabledTestAccountEmails = (cfg) =>
  (cfg.testAccounts ?? []).filter((a) => a.enabled).map((a) => normEmail(a.email));

/**
 * Is this user (object with email, or a user id) a tester right now? Testers
 * are the emails on the tester list plus every enabled test account.
 */
export const isTester = async (userOrId) => {
  if (!userOrId) return false;
  const cfg = await getTestMode();
  // Off → no lookups at all, so normal traffic pays nothing for this feature.
  if (!cfg.enabled) return false;
  const emails = new Set([...(cfg.testerEmails ?? []).map(normEmail), ...enabledTestAccountEmails(cfg)]);
  if (!emails.size) return false;
  const email =
    typeof userOrId === "object"
      ? userOrId.email
      : (await User.findById(userOrId).select("email").lean())?.email;
  return Boolean(email) && emails.has(normEmail(email));
};

/** Products this user may see by id and buy: test products too, for a tester. */
export const buyableFilter = async (userOrId) =>
  (await isTester(userOrId)) ? { $or: [{ isActive: true }, { isTest: true }] } : { isActive: true };

/**
 * Classify a priced cart. Throws when test and real products are mixed — a
 * test order is never shipped and may be paid with test keys, so a real item
 * must never ride along in one.
 */
export const classifyCart = (products) => {
  const tests = products.filter((p) => p?.isTest).length;
  if (tests && tests !== products.length) {
    throw ApiError.badRequest(
      "TEST_CART_MIXED",
      "Test products can't be ordered together with regular products. Remove one or the other.",
    );
  }
  return { isTest: tests > 0 && tests === products.length };
};

/**
 * The Razorpay key pair a test order is charged through. Refuses up front when
 * "Razorpay Test" is chosen but its keys are missing, rather than letting the
 * app open checkout with no key.
 */
export const gatewayForTestOrder = async () => {
  const { gateway } = await getTestMode();
  if (gateway === "live") return "primary";
  if (!isTestGatewayConfigured()) {
    throw ApiError.conflict(
      "TEST_GATEWAY_NOT_CONFIGURED",
      "Test Mode is set to Razorpay Test, but RAZORPAY_TEST_KEY_ID / RAZORPAY_TEST_KEY_SECRET are not set on the server.",
    );
  }
  return "test";
};

// ---------------------------------------------------------------------------
// Test products
// ---------------------------------------------------------------------------

const TEST_STOCK = 1000;

export const TEST_PRODUCT_SPECS = [
  { slug: "carnet-test-product-10", name: "Test Product ₹10", price: 10 },
  { slug: "carnet-test-product-20", name: "Test Product ₹20", price: 20 },
];

/** Create the test products if missing; always hidden, always test, stock topped up. */
export const ensureTestProducts = async () => {
  for (const spec of TEST_PRODUCT_SPECS) {
    // eslint-disable-next-line no-await-in-loop
    await Product.updateOne(
      { slug: spec.slug },
      {
        $set: { isActive: false, isTest: true, stock: TEST_STOCK, mrp: spec.price, salePrice: spec.price },
        $setOnInsert: {
          slug: spec.slug,
          name: spec.name,
          brand: "Carnet Test",
          categoryId: "cat_test_mode",
          description:
            "Test product for checking payments, cancellations, returns and refunds end to end. Visible only to Test Mode testers.",
          weightKg: 0.01,
          thumbnail: env.EMAIL_LOGO_URL,
          images: [env.EMAIL_LOGO_URL],
          tags: ["test"],
        },
      },
      { upsert: true },
    );
  }
  return listTestProducts();
};

export const listTestProducts = () =>
  Product.find({ isTest: true }).select("_id slug name salePrice stock isActive").sort({ salePrice: 1 }).lean();

export const getTestProductCards = async () =>
  Product.find({ isTest: true }).sort({ salePrice: 1 }).limit(10).lean();

// ---------------------------------------------------------------------------
// Test accounts — fixed-code sign-in managed from the admin panel
// ---------------------------------------------------------------------------

export const TEST_ACCOUNT_CODE = /^\d{4,8}$/;
const MAX_TEST_ACCOUNTS = 25;

const hashTestCode = (code) => argon2.hash(String(code), { type: argon2.argon2id });

/** The test account for `email`, or null. Disabled ones only with `includeDisabled`. */
export const findTestAccount = async (email, { includeDisabled = false } = {}) => {
  const addr = normEmail(email);
  if (!addr) return null;
  const cfg = await getTestMode();
  const acct = (cfg.testAccounts ?? []).find((a) => normEmail(a.email) === addr) ?? null;
  if (!acct) return null;
  return includeDisabled || acct.enabled ? acct : null;
};

/** True when `email` is an ENABLED test account (signs in with its fixed code). */
export const isTestAccountEmail = async (email) => Boolean(await findTestAccount(email));

/** Check a code against an enabled test account. Never throws. */
export const verifyTestAccountCode = async (email, code) => {
  const acct = await findTestAccount(email);
  if (!acct?.codeHash || !TEST_ACCOUNT_CODE.test(String(code ?? ""))) return false;
  return argon2.verify(acct.codeHash, String(code)).catch(() => false);
};

const loadConfigDoc = async () =>
  (await TestModeConfig.findById("GLOBAL")) ?? new TestModeConfig({ _id: "GLOBAL" });

/** Record a successful sign-in on the account. Best effort. */
export const touchTestAccount = async (email) => {
  try {
    const addr = normEmail(email);
    const doc = await TestModeConfig.findById("GLOBAL");
    const acct = doc?.testAccounts?.find((a) => a.email === addr);
    if (!acct) return;
    acct.lastUsedAt = new Date();
    doc.markModified("testAccounts");
    await doc.save();
    invalidateTestMode();
  } catch (err) {
    logger.warn({ err }, "could not record test account sign-in");
  }
};

const assertCode = (code) => {
  if (!TEST_ACCOUNT_CODE.test(String(code ?? ""))) {
    throw ApiError.badRequest("VALIDATION_ERROR", "The code must be 4 to 8 digits", { field: "code" });
  }
};

export const addTestAccount = async ({ email, code, enabled = true }, { by = null } = {}) => {
  const addr = normEmail(email);
  assertCode(code);
  const doc = await loadConfigDoc();
  if (doc.testAccounts.some((a) => a.email === addr)) {
    throw ApiError.conflict("TEST_ACCOUNT_EXISTS", "This email is already a test account", { field: "email" });
  }
  if (doc.testAccounts.length >= MAX_TEST_ACCOUNTS) {
    throw ApiError.badRequest("TOO_MANY_TEST_ACCOUNTS", `At most ${MAX_TEST_ACCOUNTS} test accounts are allowed`);
  }
  doc.testAccounts.push({ email: addr, codeHash: await hashTestCode(code), enabled, createdAt: new Date() });
  doc.updatedBy = by;
  doc.markModified("testAccounts");
  await doc.save();
  invalidateTestMode();
  return { email: addr, enabled };
};

export const updateTestAccount = async (email, { code, enabled } = {}, { by = null } = {}) => {
  const addr = normEmail(email);
  const doc = await TestModeConfig.findById("GLOBAL");
  const acct = doc?.testAccounts?.find((a) => a.email === addr);
  if (!acct) throw ApiError.notFound("TEST_ACCOUNT_NOT_FOUND", "No test account with this email");
  if (code !== undefined) {
    assertCode(code);
    acct.codeHash = await hashTestCode(code);
  }
  if (enabled !== undefined) acct.enabled = Boolean(enabled);
  doc.updatedBy = by;
  doc.markModified("testAccounts");
  await doc.save();
  invalidateTestMode();
  return { email: addr, enabled: acct.enabled };
};

export const removeTestAccount = async (email, { by = null } = {}) => {
  const addr = normEmail(email);
  const doc = await TestModeConfig.findById("GLOBAL");
  const before = doc?.testAccounts?.length ?? 0;
  if (!doc || !before) throw ApiError.notFound("TEST_ACCOUNT_NOT_FOUND", "No test account with this email");
  doc.testAccounts = doc.testAccounts.filter((a) => a.email !== addr);
  if (doc.testAccounts.length === before) {
    throw ApiError.notFound("TEST_ACCOUNT_NOT_FOUND", "No test account with this email");
  }
  doc.updatedBy = by;
  doc.markModified("testAccounts");
  await doc.save();
  invalidateTestMode();
  return { email: addr };
};

/**
 * First sign-in of a test account that has no customer account yet: create it,
 * with a default delivery address so checkout works on the first try (a store
 * reviewer should not have to type an address to see the app work).
 */
export const provisionTestAccountUser = async (email) => {
  const addr = normEmail(email);
  let user = await User.findByEmail(addr);
  if (user) return { user, created: false };
  user = await User.create({
    email: addr,
    emailVerified: true,
    name: "Test User",
    isProfileComplete: true,
    lastLoginAt: new Date(),
  });
  try {
    await Address.create({
      userId: user._id,
      type: "home",
      name: "Test User",
      phone: "9999999999",
      line1: "Station Road",
      city: "Godhra",
      state: "Gujarat",
      pincode: "389001",
      isDefault: true,
    });
  } catch (err) {
    logger.warn({ err, userId: user._id }, "test account default address not created");
  }
  logger.info({ userId: user._id }, "Test account user created on first sign-in.");
  return { user, created: true };
};

/**
 * One-time move of the old env-configured Play review login (REVIEWER_EMAIL /
 * REVIEWER_OTP) into admin-managed test accounts, so Play Store review keeps
 * working after the deploy. Runs at boot; does nothing once seeded, when test
 * accounts already exist, or when REVIEWER_LOGIN_ENABLED=false. After it has
 * run, the env vars are never read again.
 */
export const migrateReviewerAccount = async (source = process.env) => {
  if (source.REVIEWER_LOGIN_ENABLED === "false") return { migrated: false, reason: "disabled" };
  const doc = await loadConfigDoc();
  if (doc.testAccountsSeededAt) return { migrated: false, reason: "already_seeded" };
  if (doc.testAccounts?.length) {
    doc.testAccountsSeededAt = new Date();
    await doc.save();
    invalidateTestMode();
    return { migrated: false, reason: "accounts_exist" };
  }
  const rawEmail = normEmail(source.REVIEWER_EMAIL || "testing@carnet.com");
  const email = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(rawEmail) ? rawEmail : "testing@carnet.com";
  const code = TEST_ACCOUNT_CODE.test(String(source.REVIEWER_OTP ?? "")) ? String(source.REVIEWER_OTP) : "123456";
  doc.testAccounts.push({ email, codeHash: await hashTestCode(code), enabled: true, createdAt: new Date() });
  doc.testAccountsSeededAt = new Date();
  doc.updatedBy = "migration:reviewer-env";
  doc.markModified("testAccounts");
  await doc.save();
  invalidateTestMode();
  logger.info({ email }, "Reviewer login migrated to an admin-managed test account.");
  return { migrated: true, email };
};

/** Admin view of the accounts — never the code or its hash. */
export const listTestAccountsForAdmin = async () => {
  const cfg = await getTestMode();
  const accounts = cfg.testAccounts ?? [];
  const emails = accounts.map((a) => a.email);
  const users = emails.length
    ? await User.find({ email: mongoose.trusted({ $in: emails }) }).select("email").lean()
    : [];
  const known = new Set((users ?? []).map((u) => normEmail(u.email)));
  return accounts.map((a) => ({
    email: a.email,
    enabled: Boolean(a.enabled),
    hasAccount: known.has(normEmail(a.email)),
    lastUsedAt: a.lastUsedAt ?? null,
  }));
};
