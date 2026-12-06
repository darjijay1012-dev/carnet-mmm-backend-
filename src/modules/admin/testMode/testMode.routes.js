import { Router } from "express";
import { z } from "zod";
import asyncHandler from "../../../utils/asyncHandler.js";
// The admin panel expects the `{ success, data }` envelope (admin.response.js).
import { ok } from "../admin.response.js";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import { writeAudit } from "../models/auditLog.model.js";
import Order from "../../order/order.model.js";
import User from "../../user/user.model.js";
import TestModeConfig from "../../testMode/testMode.model.js";
import {
  addTestAccount,
  ensureTestProducts,
  getTestMode,
  invalidateTestMode,
  listTestAccountsForAdmin,
  listTestProducts,
  removeTestAccount,
  updateTestAccount,
} from "../../testMode/testMode.service.js";
import {
  isConfigured,
  isTestGatewayConfigured,
  keyIdFor,
  keyMode,
  testConnection,
} from "../../../services/razorpay.service.js";

/**
 * Admin → Test Mode (the pill in the top bar).
 *
 *   GET  /admin/test-mode                  config + gateway status + products + recent test orders
 *   PUT  /admin/test-mode                  { enabled?, testerEmails?, gateway? }
 *   POST /admin/test-mode/products         create the ₹10 / ₹20 products / top their stock up
 *   POST /admin/test-mode/test-connection  check RAZORPAY_TEST_* against Razorpay
 *
 * Test accounts (fixed-code customer sign-in, no email — Play review, QA):
 *   POST   /admin/test-mode/accounts         { email, code, enabled? }
 *   PATCH  /admin/test-mode/accounts/:email  { code?, enabled? }
 *   DELETE /admin/test-mode/accounts/:email
 * Each answers with the full GET payload. Codes are stored hashed and are
 * never returned.
 */

const mask = (id) => (id ? `${id.slice(0, 9)}…${id.slice(-4)}` : null);

const updateSchema = z
  .object({
    enabled: z.boolean().optional(),
    testerEmails: z.array(z.string().trim().toLowerCase().email()).max(20).optional(),
    gateway: z.enum(["test", "live"]).optional(),
  })
  .strict();

const code = z.string().trim().regex(/^\d{4,8}$/, "The code must be 4 to 8 digits");
const accountEmail = z.string().trim().toLowerCase().email("Enter a valid email address").max(200);

const createAccountSchema = z.object({ email: accountEmail, code, enabled: z.boolean().optional() }).strict();
const patchAccountSchema = z
  .object({ code: code.optional(), enabled: z.boolean().optional() })
  .strict()
  .refine((v) => v.code !== undefined || v.enabled !== undefined, { message: "Nothing to change" });
const accountParams = z.object({ email: accountEmail });

const view = async () => {
  const cfg = await getTestMode();
  const [products, orders, users, testAccounts] = await Promise.all([
    listTestProducts(),
    Order.find({ isTest: true }).sort({ placedAt: -1 }).limit(15).lean(),
    cfg.testerEmails.length ? User.find({ email: { $in: cfg.testerEmails } }).select("email").lean() : [],
    listTestAccountsForAdmin(),
  ]);
  const known = new Set(users.map((u) => String(u.email).toLowerCase()));
  return {
    enabled: cfg.enabled,
    gateway: cfg.gateway,
    testers: cfg.testerEmails.map((email) => ({ email, hasAccount: known.has(email) })),
    // Fixed-code sign-in accounts; every enabled one is also a tester while
    // Test Mode is on. { email, enabled, hasAccount, lastUsedAt } — no codes.
    testAccounts,
    gateways: {
      live: { configured: isConfigured(), mode: keyMode("primary"), keyId: mask(keyIdFor("primary")) },
      test: { configured: isTestGatewayConfigured(), mode: keyMode("test"), keyId: mask(keyIdFor("test")) },
    },
    products: products.map((p) => ({ id: p._id, name: p.name, price: p.salePrice, stock: p.stock, hidden: !p.isActive })),
    recentOrders: orders.map((o) => ({
      id: o.orderNumber ?? o._id,
      total: o.total,
      status: o.status,
      paymentMethod: o.payment?.method ?? null,
      paymentStatus: o.payment?.status ?? null,
      testGateway: o.payment?.gatewayMode === "test",
      placedAt: o.placedAt ?? o.createdAt,
    })),
  };
};

const router = Router();
router.use(requireAdmin);

router.get(
  "/",
  requirePerms("settings:read"),
  asyncHandler(async (_req, res) => ok(res, await view())),
);

router.put(
  "/",
  requirePerms("settings:write"),
  validate({ body: updateSchema }),
  asyncHandler(async (req, res) => {
    const before = await getTestMode();
    const set = { updatedBy: req.admin?.email ?? null };
    if (req.body.enabled !== undefined) set.enabled = req.body.enabled;
    if (req.body.testerEmails !== undefined) set.testerEmails = [...new Set(req.body.testerEmails)];
    if (req.body.gateway !== undefined) set.gateway = req.body.gateway;
    await TestModeConfig.updateOne({ _id: "GLOBAL" }, { $set: set }, { upsert: true });
    invalidateTestMode();
    // Turning it on makes sure there is something to buy.
    if (set.enabled) await ensureTestProducts();
    await writeAudit({
      req,
      action: "test_mode.update",
      resource: "settings",
      resourceId: "test_mode",
      before: { enabled: before.enabled, testerEmails: before.testerEmails, gateway: before.gateway },
      after: req.body,
    });
    return ok(res, await view());
  }),
);

router.post(
  "/products",
  requirePerms("settings:write"),
  asyncHandler(async (req, res) => {
    await ensureTestProducts();
    await writeAudit({ req, action: "test_mode.products", resource: "settings", resourceId: "test_mode" });
    return ok(res, await view());
  }),
);

router.post(
  "/accounts",
  requirePerms("settings:write"),
  validate({ body: createAccountSchema }),
  asyncHandler(async (req, res) => {
    const by = req.admin?.email ?? null;
    const result = await addTestAccount(req.body, { by });
    await writeAudit({
      req,
      action: "test_mode.account_add",
      resource: "settings",
      resourceId: "test_mode",
      after: result,
    });
    return ok(res, await view());
  }),
);

router.patch(
  "/accounts/:email",
  requirePerms("settings:write"),
  validate({ params: accountParams, body: patchAccountSchema }),
  asyncHandler(async (req, res) => {
    const by = req.admin?.email ?? null;
    const result = await updateTestAccount(req.params.email, req.body, { by });
    await writeAudit({
      req,
      action: "test_mode.account_update",
      resource: "settings",
      resourceId: "test_mode",
      // Never the code itself — only that it changed.
      after: { ...result, codeChanged: req.body.code !== undefined },
    });
    return ok(res, await view());
  }),
);

router.delete(
  "/accounts/:email",
  requirePerms("settings:write"),
  validate({ params: accountParams }),
  asyncHandler(async (req, res) => {
    const by = req.admin?.email ?? null;
    const result = await removeTestAccount(req.params.email, { by });
    await writeAudit({ req, action: "test_mode.account_remove", resource: "settings", resourceId: "test_mode", before: result });
    return ok(res, await view());
  }),
);

router.post(
  "/test-connection",
  requirePerms("settings:write"),
  asyncHandler(async (_req, res) => ok(res, await testConnection("test"))),
);

export default router;
