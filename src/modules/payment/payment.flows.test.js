import { test, describe, before, after, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Every money path end to end: pay → verify / webhook, abandoned checkout,
 * the expiry job, cancel-with-refund (customer and admin), and the return →
 * refund lifecycle the admin drives from the Returns page, including gateway
 * failures, the cron fallback and idempotency.
 *
 * Nothing here touches a network or a database:
 *  - the real `.env` is never loaded (DOTENV_CONFIG_PATH points nowhere), so
 *    neither the live Razorpay keys nor the production MONGO_URI are visible;
 *  - Razorpay is a fake client injected into the real razorpay.service;
 *  - Mongoose models keep their real schemas and validation, with the query
 *    statics served from an in-memory store;
 *  - email, push, Shiprocket and admin alerts are mocked modules.
 *
 * Run: npm test  (needs --experimental-test-module-mocks, set in package.json)
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "..", "..");
const backendRoot = path.resolve(src, "..");

process.env.DOTENV_CONFIG_PATH = path.join(backendRoot, ".env.does-not-exist");
Object.assign(process.env, {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  MONGO_URI: "mongodb://127.0.0.1:1/never-connected",
  RAZORPAY_KEY_ID: "rzp_test_fakeflows",
  RAZORPAY_KEY_SECRET: "fake_key_secret_for_tests",
  RAZORPAY_WEBHOOK_SECRET: "fake_webhook_secret",
  RAZORPAY_TEST_KEY_ID: "rzp_test_fakesandbox",
  RAZORPAY_TEST_KEY_SECRET: "fake_sandbox_secret",
  RAZORPAY_TEST_WEBHOOK_SECRET: "fake_sandbox_webhook_secret",
  CRON_ENABLED: "false",
});

// ---------------------------------------------------------------------------
// Side-effect modules → recorded no-ops
// ---------------------------------------------------------------------------

const calls = { email: [], push: [], adminAlerts: [], returnNotify: [], couponRelease: [], audit: [] };
const exportNames = (rel) =>
  [...readFileSync(path.join(src, rel), "utf8").matchAll(/^export (?:async )?(?:const|function|let|class) (\w+)/gm)].map(
    (m) => m[1],
  );
const mockModule = (rel, overrides = {}) => {
  const named = Object.fromEntries(exportNames(rel).map((n) => [n, async () => null]));
  Object.assign(named, overrides);
  mock.module(pathToFileURL(path.join(src, rel)).href, { namedExports: named, defaultExport: named });
};

mockModule("modules/order/orderEmail.js", {
  sendOrderConfirmationEmail: async (o) => calls.email.push(o.orderNumber),
});
mockModule("modules/order/shipping.service.js", { currentStatus: () => null, labelFor: () => "" });
mockModule("modules/notification/notification.service.js", { enqueue: async (n) => calls.push.push(n) });
mockModule("modules/order/orderNotify.js", {
  notifyReturnStatus: async (ret, _o, extra) => calls.returnNotify.push({ status: ret.status, ...extra }),
});
mockModule("modules/admin/notifications/notifications.service.js", {
  createAdminNotification: async (n) => calls.adminAlerts.push(n),
});
mockModule("services/shiprocket.service.js", { mapReturnCourierStatus: () => null, getCredentials: async () => null });
mockModule("modules/coupon/coupon.service.js", { releaseCouponUsage: async (id) => calls.couponRelease.push(id) });
mockModule("modules/admin/models/auditLog.model.js", { writeAudit: async (a) => calls.audit.push(a.action) });
mockModule("services/mail.service.js", { isMailConfigured: () => false });
// Transactions need a live connection; run placeOrder's work directly.
mockModule("utils/tx.js", { withOptionalTransaction: async (work) => work(null) });

// ---------------------------------------------------------------------------
// Imports (after the mocks, so the code under test picks them up)
// ---------------------------------------------------------------------------

const { default: express } = await import("express");
const { default: env } = await import("../../config/env.js");
const rzpService = await import("../../services/razorpay.service.js");
const { default: Order, Refund, Return } = await import("../order/order.model.js");
const { default: Checkout } = await import("../order/checkout.model.js");
const { default: Cart } = await import("../cart/cart.model.js");
const { default: Product } = await import("../product/product.model.js");
const { default: User } = await import("../user/user.model.js");
const payment = await import("./payment.service.js");
const orderService = await import("../order/order.service.js");
const returnFlow = await import("../order/returnFlow.service.js");
const adminReturns = await import("../admin/returns/returns.service.js");
const adminOrders = await import("../admin/orders/orders.service.js");
const { expireStalePayments, refundStatusSync, paymentRefundRecheck } = await import("../../jobs/ops.jobs.js");
const { default: webhookRouter } = await import("../webhook/webhook.routes.js");
const { default: errorHandler } = await import("../../middlewares/error.middleware.js");
const { default: Address } = await import("../address/address.model.js");
const { default: Settings } = await import("../admin/models/settings.model.js");
const { default: TestModeConfig } = await import("../testMode/testMode.model.js");
const testMode = await import("../testMode/testMode.service.js");
const productService = await import("../product/product.service.js");
const cartService = await import("../cart/cart.service.js");
const { default: Category } = await import("../category/category.model.js");

// ---------------------------------------------------------------------------
// In-memory Mongoose store: real schemas, validation and documents
// ---------------------------------------------------------------------------

const stores = new Map();
const productIncs = [];

const getPath = (obj, p) => p.split(".").reduce((v, k) => (v == null ? undefined : v[k]), obj);
const same = (a, b) => (a ?? null) === (b ?? null) || String(a) === String(b);
const matchValue = (actual, cond) => {
  if (cond && typeof cond === "object" && !(cond instanceof Date) && Object.keys(cond).some((k) => k.startsWith("$"))) {
    return Object.entries(cond).every(([op, v]) => {
      switch (op) {
        case "$in": return v.some((x) => same(actual, x));
        case "$nin": return !v.some((x) => same(actual, x));
        case "$ne": return !same(actual, v);
        case "$lt": return actual < v;
        case "$lte": return actual <= v;
        case "$gt": return actual > v;
        case "$gte": return actual >= v;
        default: throw new Error(`fake store: unsupported operator ${op}`);
      }
    });
  }
  return same(actual, cond);
};
const matches = (obj, filter = {}) =>
  Object.entries(filter).every(([k, cond]) =>
    k === "$or" ? cond.some((f) => matches(obj, f)) : k === "$and" ? cond.every((f) => matches(obj, f)) : matchValue(getPath(obj, k), cond),
  );

class FakeQuery {
  constructor(run) { this.run = run; }
  sort(spec) { this.sortSpec = spec; return this; }
  limit(n) { this.limitN = n; return this; }
  skip() { return this; }
  select() { return this; }
  session() { return this; }
  setOptions() { return this; }
  lean() { this.isLean = true; return this; }
  then(ok, fail) {
    return (async () => {
      let r = await this.run(this);
      if (Array.isArray(r) && this.sortSpec) {
        const [[key, dir]] = Object.entries(this.sortSpec);
        r = [...r].sort((a, b) => (getPath(a, key) > getPath(b, key) ? dir : -dir));
      }
      if (Array.isArray(r) && this.limitN) r = r.slice(0, this.limitN);
      return r;
    })().then(ok, fail);
  }
}

const installStore = (Model, { createdAtTick = true } = {}) => {
  const rows = new Map(); // _id → plain snapshot
  stores.set(Model.modelName, rows);
  const snap = (doc) => structuredClone(doc.toObject({ depopulate: true, virtuals: false, transform: false }));
  const out = (obj, q) => (obj == null ? null : q?.isLean ? structuredClone(obj) : Model.hydrate(structuredClone(obj)));
  const all = () => [...rows.values()];
  // Each saved doc gets a strictly later createdAt, so "latest" sorts are stable.
  let tick = Date.now();

  Model.prototype.save = async function save() {
    await this.validate();
    const hasTs = Boolean(Model.schema.path("createdAt"));
    if (hasTs) {
      if (!this.createdAt) this.createdAt = createdAtTick ? new Date((tick += 1000)) : new Date();
      this.updatedAt = new Date();
    }
    rows.set(String(this._id), snap(this));
    return this;
  };
  const applyUpdate = (doc, update) => {
    for (const [k, v] of Object.entries(update.$set ?? {})) doc.set(k, v);
    for (const [k, v] of Object.entries(update.$inc ?? {})) doc.set(k, (doc.get(k) ?? 0) + v);
    for (const [k, v] of Object.entries(update.$push ?? {})) doc.get(k).push(v);
  };
  Model.findOne = (filter) => new FakeQuery((q) => out(all().find((r) => matches(r, filter)), q));
  Model.findById = (id) => new FakeQuery((q) => out(rows.get(String(id)), q));
  Model.find = (filter) => new FakeQuery((q) => all().filter((r) => matches(r, filter)).map((r) => out(r, q)));
  Model.countDocuments = async (filter) => all().filter((r) => matches(r, filter)).length;
  Model.create = async (input) => {
    const docs = await Promise.all([].concat(input).map((d) => new Model(d).save()));
    return Array.isArray(input) ? docs : docs[0];
  };
  Model.findOneAndUpdate = (filter, update, opts = {}) =>
    new FakeQuery(async (q) => {
      const hit = all().find((r) => matches(r, filter));
      let doc;
      if (hit) doc = Model.hydrate(structuredClone(hit));
      else if (opts.upsert) {
        const seed = Object.fromEntries(Object.entries(filter).filter(([, v]) => typeof v !== "object"));
        doc = new Model({ ...seed, ...(update.$setOnInsert ?? {}) });
      } else return null;
      applyUpdate(doc, update);
      await doc.save();
      return out(rows.get(String(doc._id)), q);
    });
  Model.updateOne = async (filter, update, opts = {}) => {
    const hit = all().find((r) => matches(r, filter));
    if (!hit && opts.upsert) {
      const seed = Object.fromEntries(Object.entries(filter).filter(([, v]) => typeof v !== "object"));
      const doc = new Model({ ...seed, ...(update.$setOnInsert ?? {}) });
      applyUpdate(doc, update);
      await doc.save();
      return { matchedCount: 0, modifiedCount: 0, upsertedCount: 1 };
    }
    if (!hit) return { matchedCount: 0, modifiedCount: 0 };
    const doc = Model.hydrate(structuredClone(hit));
    applyUpdate(doc, update);
    await doc.save();
    return { matchedCount: 1, modifiedCount: 1 };
  };
  return rows;
};

installStore(Order);
installStore(Checkout);
installStore(Refund);
installStore(Return);
installStore(Cart);
installStore(Address);
installStore(TestModeConfig);
installStore(Product);
// Record stock moves (the existing scenarios' products only exist as order lines).
const storeProductUpdate = Product.updateOne;
Product.updateOne = async (filter, update, opts) => {
  if (update.$inc) productIncs.push({ productId: filter._id, inc: update.$inc });
  return storeProductUpdate(filter, update, opts);
};
Settings.findById = () => new FakeQuery(() => null); // store defaults
Category.findById = () => new FakeQuery(() => null);
const USERS = {
  usr_1: { _id: "usr_1", name: "Asha", email: "asha@example.test" },
  usr_2: { _id: "usr_2", name: "Ravi", email: "ravi@example.test" },
};
User.findById = (id) => new FakeQuery(() => USERS[id] ?? USERS.usr_1);
User.find = () => new FakeQuery(() => []);

// ---------------------------------------------------------------------------
// Fake Razorpay: behaves like the real API for the calls the backend makes
// ---------------------------------------------------------------------------

const rzpError = (statusCode, description) =>
  Object.assign(new Error(description), { statusCode, error: { code: "BAD_REQUEST_ERROR", description } });

/** One fake Razorpay account. Two are made: live keys and Test Mode keys. */
const makeGateway = (tag) => {
const gw = {
  tag,
  orders: new Map(),
  payments: new Map(),
  refunds: new Map(),
  captures: [],
  seq: 0,
  /** "pending" (real Razorpay's usual first answer) | "processed" | "failed" | "throw" */
  refundOutcome: "pending",
  fetchPaymentsFails: false,
  reset() {
    this.orders.clear(); this.payments.clear(); this.refunds.clear(); this.captures = [];
    this.refundOutcome = "pending"; this.fetchPaymentsFails = false;
  },
  id(prefix) { this.seq += 1; return `${prefix}_${this.tag}${String(this.seq).padStart(6, "0")}`; },
};

const fakeClient = {
  orders: {
    create: async ({ amount, currency, receipt, notes }) => {
      if (!Number.isInteger(amount)) throw rzpError(400, "amount must be an integer in paise");
      const o = { id: gw.id("order"), entity: "order", amount, currency, receipt, notes, status: "created" };
      gw.orders.set(o.id, o);
      return o;
    },
    all: async () => ({ items: [...gw.orders.values()].slice(0, 1) }),
    fetchPayments: async (orderId) => {
      if (gw.fetchPaymentsFails) throw Object.assign(new Error("socket hang up"), { statusCode: 502 });
      if (!gw.orders.has(orderId)) throw rzpError(400, "The id provided does not exist");
      return { items: [...gw.payments.values()].filter((p) => p.order_id === orderId) };
    },
  },
  payments: {
    fetch: async (id) => {
      const p = gw.payments.get(id);
      if (!p) throw rzpError(400, "The id provided does not exist");
      return { ...p };
    },
    capture: async (id, amount, currency) => {
      const p = gw.payments.get(id);
      if (p.status !== "authorized") throw rzpError(400, "This payment has already been captured");
      if (amount !== p.amount || currency !== p.currency) throw rzpError(400, "Capture amount mismatch");
      p.status = "captured";
      gw.captures.push(id);
      return { ...p };
    },
    refund: async (paymentId, { amount, notes }) => {
      const p = gw.payments.get(paymentId);
      if (!p) throw rzpError(400, "The id provided does not exist");
      if (p.status !== "captured") throw rzpError(400, "Only captured payments can be refunded");
      if (gw.refundOutcome === "throw") throw rzpError(400, "Refund could not be processed. Try again later");
      if (amount > p.amount - p.amount_refunded) {
        throw rzpError(400, "The refund amount provided is greater than amount captured");
      }
      p.amount_refunded += amount;
      const r = { id: gw.id("rfnd"), payment_id: paymentId, amount, notes, status: gw.refundOutcome };
      gw.refunds.set(r.id, r);
      return { ...r };
    },
    fetchRefund: async (_paymentId, refundId) => ({ ...gw.refunds.get(refundId) }),
  },
};
return { gw, client: fakeClient };
};

const { gw, client: fakeClient } = makeGateway("LIVE");
const { gw: gwTest, client: fakeTestClient } = makeGateway("SANDBOX");

/** The customer completes the Razorpay sheet. Returns what the SDK hands the app. */
const customerPays = (razorpayOrderId, { method = "upi", captured = true, g = gw, secret } = {}) => {
  const o = g.orders.get(razorpayOrderId);
  const p = {
    id: g.id("pay"),
    entity: "payment",
    order_id: razorpayOrderId,
    amount: o.amount,
    currency: o.currency,
    amount_refunded: 0,
    method,
    status: captured ? "captured" : "authorized",
    created_at: Math.floor(Date.now() / 1000),
  };
  g.payments.set(p.id, p);
  const signature = createHmac("sha256", secret ?? env.RAZORPAY_KEY_SECRET)
    .update(`${razorpayOrderId}|${p.id}`)
    .digest("hex");
  return { razorpayPaymentId: p.id, razorpaySignature: signature };
};

// ---------------------------------------------------------------------------
// Webhook server (same raw-body capture as app.js)
// ---------------------------------------------------------------------------

let server;
let baseUrl;
let evtSeq = 0;
const sendWebhook = async (event, payload, { secret = env.RAZORPAY_WEBHOOK_SECRET, signature } = {}) => {
  evtSeq += 1;
  const body = JSON.stringify({ id: `evt_${evtSeq}`, event, payload });
  const sig = signature ?? createHmac("sha256", secret).update(body).digest("hex");
  const res = await fetch(`${baseUrl}/v1/webhooks/razorpay`, {
    method: "POST",
    headers: { "content-type": "application/json", "x-razorpay-signature": sig },
    body,
  });
  return { status: res.status, body: await res.json() };
};
const paymentEntity = (paymentId) => ({ payment: { entity: { ...gw.payments.get(paymentId) } } });
const refundEntity = (providerRefundId, extra = {}) => ({
  refund: { entity: { ...gw.refunds.get(providerRefundId), ...extra } },
});

// ---------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------

const USER = "usr_1";
const fakeReq = { admin: { id: "adm_1", email: "admin@example.test", role: "Super Admin" }, ip: "127.0.0.1", headers: {} };

/**
 * An unpaid order as placeOrder left it before unpaid checkouts were kept
 * apart from orders: in `orders` already, stock taken, Razorpay order created.
 * Any still waiting when the new version goes live must keep working. The new
 * flow is covered end to end in order/checkout.mongo.test.js.
 */
const placeOnlineOrder = async ({ items = [{ price: 499, qty: 2 }, { price: 250.5, qty: 1 }], delivery = 40, discount = 0 } = {}) => {
  const lines = items.map((it, i) => ({
    productId: `prd_${i + 1}`,
    name: `Product ${i + 1}`,
    brand: "Carnet",
    unitPrice: it.price,
    mrp: it.price,
    qty: it.qty,
    lineTotal: it.price * it.qty,
  }));
  const subtotal = lines.reduce((a, l) => a + l.lineTotal, 0);
  const total = Math.round((subtotal + delivery - discount) * 100) / 100;
  const order = await new Order({
    userId: USER,
    status: "pending_payment",
    items: lines,
    subtotal,
    delivery,
    discount,
    total,
    address: { name: "Asha", phone: "9876543210", line1: "1 MG Road", city: "Pune", state: "Maharashtra", pincode: "411001" },
    payment: { method: "online", status: "pending" },
    timeline: [{ code: "placed", label: "Order Placed", at: null, done: false }],
  }).save();
  const rzpOrder = await rzpService.createOrder({
    amountInPaise: Math.round(total * 100),
    currency: "INR",
    receipt: order.orderNumber,
    notes: { internalOrderId: order._id, userId: USER },
  });
  order.payment.razorpayOrderId = rzpOrder.id;
  await order.save();
  return { order, rzpOrder };
};

const placeCodOrder = async () =>
  new Order({
    userId: USER,
    status: "placed",
    items: [{ productId: "prd_9", name: "COD item", brand: "Carnet", unitPrice: 300, mrp: 300, qty: 1, lineTotal: 300 }],
    subtotal: 300,
    delivery: 0,
    total: 300,
    address: { name: "Asha", phone: "9876543210", line1: "1 MG Road", city: "Pune", state: "Maharashtra", pincode: "411001" },
    payment: { method: "cod", status: "pending" },
  }).save();

const paidOrder = async (opts) => {
  const { order, rzpOrder } = await placeOnlineOrder(opts);
  const pay = customerPays(rzpOrder.id);
  await payment.verifyPayment(USER, { orderId: order._id, razorpayOrderId: rzpOrder.id, ...pay });
  return { order: await Order.findById(order._id), rzpOrder, pay };
};

/** A delivered paid order with a return requested for `lines` ([index, qty]). */
const deliveredWithReturn = async (lines = [[0, 1]]) => {
  const { order, pay } = await paidOrder();
  order.status = "returned";
  order.timeline.push({ code: "delivered", label: "Delivered", at: new Date(), done: true });
  order.timeline.push({ code: "returned", label: "Return Requested", at: new Date(), done: true });
  await order.save();
  const ret = await Return.create({
    orderId: order._id,
    userId: USER,
    items: lines.map(([i, qty]) => ({ orderItemId: order.items[i]._id, qty })),
    reason: "Damaged",
    status: "requested",
    events: [{ code: "requested", label: "Return Requested", at: new Date() }],
  });
  return { order, ret, pay };
};

const reload = (M, id) => M.findById(id);
const refundsFor = (orderId) => Refund.find({ orderId });

before(async () => {
  assert.ok(env.RAZORPAY_KEY_ID.startsWith("rzp_test_fake"), "tests must never see real Razorpay keys");
  rzpService.__setClientForTests(fakeClient);
  rzpService.__setClientForTests(fakeTestClient, "test");
  const app = express();
  app.use(express.json({ verify: (req, _res, buf) => { req.rawBody = buf; } }));
  app.use("/v1/webhooks", webhookRouter);
  app.use(errorHandler);
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.closeAllConnections();
  server?.close();
});
beforeEach(() => {
  gw.reset();
  gwTest.reset();
  testMode.invalidateTestMode();
  for (const rows of stores.values()) rows.clear();
  productIncs.length = 0;
  for (const k of Object.keys(calls)) calls[k].length = 0;
});

// ===========================================================================
// 1. Paying
// ===========================================================================

describe("1. Online payment", () => {
  test("1.1 Razorpay order is created for the exact total in paise", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    assert.equal(order.total, 1288.5);
    assert.equal(rzpOrder.amount, 128850);
    assert.equal(rzpOrder.currency, "INR");
    assert.equal(rzpOrder.receipt, order.orderNumber);
  });

  test("1.2 Valid signature → order paid, placed, one confirmation, method recorded", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    const pay = customerPays(rzpOrder.id, { method: "card" });
    const res = await payment.verifyPayment(USER, { orderId: order._id, razorpayOrderId: rzpOrder.id, ...pay });
    assert.equal(res.order.status, "placed");
    assert.equal(res.order.payment.status, "paid");
    const saved = await reload(Order, order._id);
    assert.equal(saved.payment.razorpayPaymentId, pay.razorpayPaymentId);
    assert.equal(saved.payment.gatewayMethod, "card");
    assert.deepEqual(calls.email, [order.orderNumber]);
    assert.equal(calls.push.filter((p) => p.type === "payment_success").length, 1);
  });

  test("1.3 Tampered signature is rejected and the order stays unpaid", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    const pay = customerPays(rzpOrder.id);
    await assert.rejects(
      payment.verifyPayment(USER, {
        orderId: order._id,
        razorpayOrderId: rzpOrder.id,
        razorpayPaymentId: pay.razorpayPaymentId,
        razorpaySignature: "0".repeat(64),
      }),
      { code: "INVALID_SIGNATURE" },
    );
    assert.equal((await reload(Order, order._id)).payment.status, "pending");
    assert.equal(calls.email.length, 0);
  });

  test("1.4 Signature for a different Razorpay order is rejected", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    const other = await placeOnlineOrder();
    const pay = customerPays(other.rzpOrder.id);
    await assert.rejects(
      payment.verifyPayment(USER, { orderId: order._id, razorpayOrderId: rzpOrder.id, ...pay }),
      { code: "INVALID_SIGNATURE" },
    );
  });

  test("1.5 Another customer cannot verify someone else's order", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    const pay = customerPays(rzpOrder.id);
    await assert.rejects(
      payment.verifyPayment("usr_other", { orderId: order._id, razorpayOrderId: rzpOrder.id, ...pay }),
      { code: "ORDER_NOT_FOUND" },
    );
  });

  test("1.6 Webhook first, then the app's verify: paid once, one confirmation", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    const pay = customerPays(rzpOrder.id);
    const hook = await sendWebhook("payment.captured", paymentEntity(pay.razorpayPaymentId));
    assert.equal(hook.status, 200);
    assert.equal((await reload(Order, order._id)).payment.status, "paid");
    const res = await payment.verifyPayment(USER, { orderId: order._id, razorpayOrderId: rzpOrder.id, ...pay });
    assert.equal(res.order.payment.status, "paid");
    assert.equal(calls.email.length, 1, "customer must get exactly one confirmation");
  });

  test("1.7 Payment left at 'authorized' (manual-capture account) is captured", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    const pay = customerPays(rzpOrder.id, { captured: false });
    await payment.verifyPayment(USER, { orderId: order._id, razorpayOrderId: rzpOrder.id, ...pay });
    assert.deepEqual(gw.captures, [pay.razorpayPaymentId]);
    assert.equal(gw.payments.get(pay.razorpayPaymentId).status, "captured");
  });
});

// ===========================================================================
// 2. Webhook security
// ===========================================================================

describe("2. Webhook security", () => {
  test("2.1 Wrong webhook secret → 401, nothing changes", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    const pay = customerPays(rzpOrder.id);
    const res = await sendWebhook("payment.captured", paymentEntity(pay.razorpayPaymentId), { secret: "attacker" });
    assert.equal(res.status, 401);
    assert.equal((await reload(Order, order._id)).payment.status, "pending");
  });

  test("2.2 Missing signature header → 401", async () => {
    const res = await fetch(`${baseUrl}/v1/webhooks/razorpay`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: "evt_x", event: "payment.captured", payload: {} }),
    });
    assert.equal(res.status, 401);
  });

  test("2.3 Non-hex signature does not crash the server → 401", async () => {
    const res = await sendWebhook("payment.captured", {}, { signature: "not-hex!!" });
    assert.equal(res.status, 401);
  });

  test("2.4 Replayed event id is ignored", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    const pay = customerPays(rzpOrder.id);
    const body = JSON.stringify({ id: "evt_replay", event: "payment.captured", payload: paymentEntity(pay.razorpayPaymentId) });
    const sig = createHmac("sha256", env.RAZORPAY_WEBHOOK_SECRET).update(body).digest("hex");
    const post = () => fetch(`${baseUrl}/v1/webhooks/razorpay`, {
      method: "POST", headers: { "content-type": "application/json", "x-razorpay-signature": sig }, body,
    }).then((r) => r.json());
    await post();
    const second = await post();
    assert.equal(second.data?.idempotent ?? second.idempotent, true);
    assert.equal((await reload(Order, order._id)).payment.status, "paid");
  });
});

// ===========================================================================
// 3. Failed / abandoned / late payments
// ===========================================================================

describe("3. Failed, abandoned and late payments", () => {
  test("3.1 payment.failed → failed; customer backs out → cancelled, restocked, coupon & cart returned", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    await sendWebhook("payment.failed", { payment: { entity: { id: "pay_x", order_id: rzpOrder.id, status: "failed" } } });
    assert.equal((await reload(Order, order._id)).payment.status, "failed");

    const res = await payment.cancelPayment(USER, { orderId: order._id });
    assert.equal(res.restored, true);
    const saved = await reload(Order, order._id);
    assert.equal(saved.status, "cancelled");
    assert.equal(saved.payment.status, "cancelled");
    assert.deepEqual(productIncs.map((p) => p.inc.stock), [2, 1]);
    assert.deepEqual(calls.couponRelease, [order._id]);
    const cart = await Cart.findOne({ userId: USER });
    assert.equal(cart.items.length, 2);
  });

  test("3.2 Sheet says 'cancelled' but Razorpay actually captured → order kept and marked paid", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    customerPays(rzpOrder.id);
    const res = await payment.cancelPayment(USER, { orderId: order._id });
    assert.equal(res.restored, false);
    assert.equal(res.order.paymentStatus, "paid");
    assert.equal((await reload(Order, order._id)).status, "placed");
    assert.equal(productIncs.length, 0, "a paid order must not be restocked");
  });

  test("3.3 Expiry job cancels a truly unpaid order after 30 min", async () => {
    const { order } = await placeOnlineOrder();
    await Order.updateOne({ _id: order._id }, { $set: { placedAt: new Date(Date.now() - 31 * 60 * 1000) } });
    const r = await expireStalePayments.handler({ params: {} });
    assert.equal(r.affected, 1);
    assert.equal((await reload(Order, order._id)).status, "cancelled");
    assert.equal(productIncs.length, 2);
  });

  test("3.4 Expiry job finds a payment the app never confirmed → marks paid, does not cancel", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    customerPays(rzpOrder.id); // app died before /payments/verify, no webhook configured
    await Order.updateOne({ _id: order._id }, { $set: { placedAt: new Date(Date.now() - 31 * 60 * 1000) } });
    const r = await expireStalePayments.handler({ params: {} });
    assert.equal(r.affected, 0);
    assert.equal(r.recovered, 1);
    const saved = await reload(Order, order._id);
    assert.equal(saved.status, "placed");
    assert.equal(saved.payment.status, "paid");
    assert.equal(calls.email.length, 1);
  });

  test("3.5 Expiry job leaves the order alone when Razorpay is unreachable", async () => {
    const { order } = await placeOnlineOrder();
    await Order.updateOne({ _id: order._id }, { $set: { placedAt: new Date(Date.now() - 31 * 60 * 1000) } });
    gw.fetchPaymentsFails = true;
    const r = await expireStalePayments.handler({ params: {} });
    assert.equal(r.affected, 0);
    assert.equal((await reload(Order, order._id)).status, "pending_payment");
  });

  test("3.6 Order created under other keys (e.g. test mode) still expires under live keys", async () => {
    const { order } = await placeOnlineOrder();
    await Order.updateOne(
      { _id: order._id },
      { $set: { placedAt: new Date(Date.now() - 31 * 60 * 1000), "payment.razorpayOrderId": "order_from_test_mode" } },
    );
    const r = await expireStalePayments.handler({ params: {} });
    assert.equal(r.affected, 1);
  });

  test("3.7 Payment captured after expiry (late webhook) revives the order and re-takes stock", async () => {
    const { order, rzpOrder } = await placeOnlineOrder();
    await Order.updateOne({ _id: order._id }, { $set: { placedAt: new Date(Date.now() - 31 * 60 * 1000) } });
    await expireStalePayments.handler({ params: {} });
    assert.equal((await reload(Order, order._id)).status, "cancelled");
    productIncs.length = 0;

    const pay = customerPays(rzpOrder.id);
    await sendWebhook("payment.captured", paymentEntity(pay.razorpayPaymentId));
    const saved = await reload(Order, order._id);
    assert.equal(saved.status, "placed");
    assert.equal(saved.payment.status, "paid");
    assert.deepEqual(productIncs.map((p) => p.inc.stock), [-2, -1]);
  });
});

// ===========================================================================
// 4. Cancellation refunds
// ===========================================================================

describe("4. Cancelling a paid order refunds it in full", () => {
  test("4.1 Customer cancels → full Razorpay refund → refund.processed → payment refunded", async () => {
    const { order, pay } = await paidOrder();
    const res = await orderService.cancelOrder(USER, order._id, { reason: "Changed my mind" });
    assert.equal(res.status, "cancelled");

    const [refund] = await refundsFor(order._id);
    assert.equal(refund.method, "razorpay");
    assert.equal(refund.amount, 1288.5);
    assert.equal(refund.status, "pending");
    assert.equal(gw.refunds.get(refund.providerRefundId).amount, 128850);
    assert.equal(gw.payments.get(pay.razorpayPaymentId).amount_refunded, 128850);

    await sendWebhook("refund.processed", refundEntity(refund.providerRefundId, { status: "processed" }));
    assert.equal((await reload(Refund, refund._id)).status, "processed");
    const saved = await reload(Order, order._id);
    assert.equal(saved.payment.status, "refunded");
    assert.ok(saved.payment.refundedAt);
  });

  test("4.2 Refund rejected by Razorpay → order is NOT cancelled, error surfaced", async () => {
    const { order } = await paidOrder();
    gw.refundOutcome = "throw";
    await assert.rejects(orderService.cancelOrder(USER, order._id, { reason: "x" }), { code: "REFUND_FAILED" });
    const saved = await reload(Order, order._id);
    assert.equal(saved.status, "placed");
    assert.equal(saved.payment.status, "paid");
    assert.equal((await refundsFor(order._id)).length, 0);
  });

  test("4.3 Admin cancels a paid order → full refund, audit logged", async () => {
    const { order } = await paidOrder();
    const res = await adminOrders.cancel(order._id, { reason: "Out of stock" }, fakeReq);
    assert.equal(res.refund.amount, 1288.5);
    assert.equal((await reload(Order, order._id)).status, "cancelled");
    assert.ok(calls.audit.includes("order.cancel"));
  });

  test("4.4 Cancelling twice never refunds twice", async () => {
    const { order } = await paidOrder();
    await adminOrders.cancel(order._id, { reason: "x" }, fakeReq);
    await assert.rejects(adminOrders.cancel(order._id, { reason: "x" }, fakeReq), { code: "INVALID_STATE" });
    assert.equal(gw.refunds.size, 1);
  });

  test("4.5 Cancelling a COD order creates no gateway refund", async () => {
    const order = await placeCodOrder();
    await orderService.cancelOrder(USER, order._id, { reason: "x" });
    assert.equal(gw.refunds.size, 0);
    assert.equal((await refundsFor(order._id)).length, 0);
  });

  test("4.6 Instant refund (Razorpay answers 'processed') settles without a webhook", async () => {
    const { order } = await paidOrder();
    gw.refundOutcome = "processed";
    await orderService.cancelOrder(USER, order._id, { reason: "x" });
    const [refund] = await refundsFor(order._id);
    assert.equal(refund.status, "processed");
    assert.equal((await reload(Order, order._id)).payment.status, "refunded");
  });
});

// ===========================================================================
// 5. Returns → refund, driven from the admin Returns page
// ===========================================================================

describe("5. Return and refund from the admin panel", () => {
  test("5.1 Full lifecycle: approve → picked → received+restock → partial refund → refunded", async () => {
    const { order, ret, pay } = await deliveredWithReturn([[0, 1]]); // 1 × ₹499
    let view = await adminReturns.approve(ret._id, { note: "ok" }, fakeReq);
    assert.equal(view.status, "approved");
    assert.ok(view.actions.includes("refund"));
    assert.equal(view.refundMethod, "razorpay");

    view = await adminReturns.picked(ret._id, fakeReq);
    assert.equal(view.status, "picked");
    view = await adminReturns.received(ret._id, { restock: true }, fakeReq);
    assert.equal(view.status, "item_received");
    assert.equal(view.restocked, true);
    assert.equal(view.expectedRefund, 499);

    view = await adminReturns.refund(ret._id, { amount: view.expectedRefund }, fakeReq);
    assert.equal(view.status, "received", "Refund Initiated while Razorpay processes it");
    assert.equal(view.refund.status, "pending");
    assert.equal(gw.payments.get(pay.razorpayPaymentId).amount_refunded, 49900);

    await sendWebhook("refund.processed", refundEntity(view.refund.providerRefundId, { status: "processed" }));
    view = await adminReturns.getById(ret._id);
    assert.equal(view.status, "refunded");
    assert.equal(view.refund.status, "processed");
    assert.equal(view.maxRefundable, 789.5);
    const saved = await reload(Order, order._id);
    assert.equal(saved.payment.status, "paid", "a partial refund leaves the payment paid");
    assert.ok(calls.returnNotify.some((n) => n.status === "refunded"));
  });

  test("5.2 Refund straight from Approved (no pickup) is allowed", async () => {
    const { ret } = await deliveredWithReturn();
    await adminReturns.approve(ret._id, {}, fakeReq);
    const view = await adminReturns.refund(ret._id, { amount: 100 }, fakeReq);
    assert.equal(view.refund.amount, 100);
  });

  test("5.3 Refund before approval is refused", async () => {
    const { ret } = await deliveredWithReturn();
    await assert.rejects(adminReturns.refund(ret._id, { amount: 100 }, fakeReq), { code: "INVALID_RETURN_STATE" });
    assert.equal(gw.refunds.size, 0);
  });

  test("5.4 Refunding more than was paid is refused before Razorpay is called", async () => {
    const { ret } = await deliveredWithReturn();
    await adminReturns.approve(ret._id, {}, fakeReq);
    await assert.rejects(adminReturns.refund(ret._id, { amount: 5000 }, fakeReq), { code: "REFUND_TOO_LARGE" });
    assert.equal(gw.refunds.size, 0);
  });

  test("5.5 Same idempotency key (double-click) → one refund", async () => {
    const { ret } = await deliveredWithReturn();
    await adminReturns.approve(ret._id, {}, fakeReq);
    await adminReturns.refund(ret._id, { amount: 499, idempotencyKey: "click-1" }, fakeReq);
    await adminReturns.refund(ret._id, { amount: 499, idempotencyKey: "click-1" }, fakeReq);
    assert.equal(gw.refunds.size, 1);
  });

  test("5.6 Second refund while one is in flight is refused (return already Refund Initiated)", async () => {
    const { ret } = await deliveredWithReturn();
    await adminReturns.approve(ret._id, {}, fakeReq);
    await adminReturns.refund(ret._id, { amount: 499 }, fakeReq);
    await assert.rejects(adminReturns.refund(ret._id, { amount: 499 }, fakeReq), { code: "INVALID_RETURN_STATE" });
    assert.equal(gw.refunds.size, 1);
  });

  test("5.7 refund.failed → return goes back, admin alerted, retry succeeds", async () => {
    const { ret } = await deliveredWithReturn();
    await adminReturns.approve(ret._id, {}, fakeReq);
    await adminReturns.received(ret._id, { restock: false }, fakeReq);
    let view = await adminReturns.refund(ret._id, { amount: 499 }, fakeReq);
    await sendWebhook("refund.failed", refundEntity(view.refund.providerRefundId, {
      status: "failed", error_description: "Bank account closed",
    }));
    view = await adminReturns.getById(ret._id);
    assert.equal(view.status, "item_received");
    assert.equal(view.refund.status, "failed");
    assert.equal(view.refund.failureReason, "Bank account closed");
    assert.ok(view.actions.includes("refund"), "admin can retry");
    assert.ok(calls.adminAlerts.some((a) => a.title.startsWith("Refund failed")));
    assert.equal(view.maxRefundable, 1288.5, "a failed refund does not count against the order");

    gw.refundOutcome = "processed";
    view = await adminReturns.refund(ret._id, { amount: 499 }, fakeReq);
    assert.equal(view.status, "refunded");
  });

  test("5.8 Webhook missed → 'Check refund status' button and the cron both settle it", async () => {
    const { ret } = await deliveredWithReturn();
    await adminReturns.approve(ret._id, {}, fakeReq);
    let view = await adminReturns.refund(ret._id, { amount: 499 }, fakeReq);
    assert.ok(view.actions.includes("check_refund"));
    gw.refunds.get(view.refund.providerRefundId).status = "processed"; // settled at Razorpay, no webhook

    view = await adminReturns.refundStatus(ret._id, fakeReq);
    assert.equal(view.status, "refunded");

    // And the cron path, for a second return on a fresh order.
    const second = await deliveredWithReturn();
    await adminReturns.approve(second.ret._id, {}, fakeReq);
    const v2 = await adminReturns.refund(second.ret._id, { amount: 499 }, fakeReq);
    gw.refunds.get(v2.refund.providerRefundId).status = "processed";
    // The cron skips refunds younger than 2 minutes. createdAt is immutable in
    // Mongoose, so backdate the stored row directly.
    stores.get("Refund").get(String(v2.refund.id)).createdAt = new Date(Date.now() - 5 * 60 * 1000);
    const r = await refundStatusSync.handler();
    assert.equal(r.affected, 1);
    assert.equal((await adminReturns.getById(second.ret._id)).status, "refunded");
  });

  test("5.9 Returning everything → payment flips to refunded", async () => {
    const { order, ret } = await deliveredWithReturn([[0, 2], [1, 1]]);
    await adminReturns.approve(ret._id, {}, fakeReq);
    gw.refundOutcome = "processed";
    const view = await adminReturns.refund(ret._id, { amount: 1288.5 }, fakeReq);
    assert.equal(view.status, "refunded");
    assert.equal((await reload(Order, order._id)).payment.status, "refunded");
  });

  test("5.10 Rejecting a return puts the order back to delivered, no money moves", async () => {
    const { order, ret } = await deliveredWithReturn();
    const view = await adminReturns.reject(ret._id, { reason: "Used item" }, fakeReq);
    assert.equal(view.status, "rejected");
    assert.equal((await reload(Order, order._id)).status, "delivered");
    assert.equal(gw.refunds.size, 0);
  });
});

// ===========================================================================
// 6. COD refunds
// ===========================================================================

describe("6. Cash-on-delivery refunds", () => {
  const codReturn = async () => {
    const order = await placeCodOrder();
    order.status = "returned";
    order.payment.status = "paid";
    await order.save();
    const ret = await Return.create({
      orderId: order._id, userId: USER, items: [{ orderItemId: order.items[0]._id, qty: 1 }],
      reason: "Wrong size", status: "approved", events: [],
    });
    return { order, ret };
  };

  test("6.1 COD return defaults to a manual refund and Razorpay is refused", async () => {
    const { ret } = await codReturn();
    const view = await adminReturns.getById(ret._id);
    assert.equal(view.refundMethod, "manual");
    await assert.rejects(
      adminReturns.refund(ret._id, { amount: 300, method: "razorpay" }, fakeReq),
      { code: "REFUND_METHOD_UNAVAILABLE" },
    );
    assert.equal(gw.refunds.size, 0);
  });

  test("6.2 Manual (UPI/bank) refund with reference settles immediately", async () => {
    const { ret } = await codReturn();
    const view = await adminReturns.refund(ret._id, { amount: 300, method: "manual", reference: "UPI-REF-123" }, fakeReq);
    assert.equal(view.status, "refunded");
    assert.equal(view.refund.method, "manual");
    assert.equal(view.refund.reference, "UPI-REF-123");
    assert.equal(gw.refunds.size, 0);
  });
});

// ===========================================================================
// 7. Admin Test Mode
// ===========================================================================

describe("7. Admin Test Mode", () => {
  const TESTER = "usr_1"; // asha@example.test
  const STRANGER = "usr_2"; // ravi@example.test

  const enableTestMode = async ({ gateway = "test", enabled = true } = {}) => {
    await TestModeConfig.updateOne(
      { _id: "GLOBAL" },
      { $set: { enabled, gateway, testerEmails: ["asha@example.test"] } },
      { upsert: true },
    );
    testMode.invalidateTestMode();
    return testMode.ensureTestProducts();
  };
  const addressFor = (userId) =>
    Address.create({
      userId, name: "Asha", phone: "9876543210", line1: "1 MG Road", city: "Godhra", state: "Gujarat", pincode: "389001",
    });
  const realProduct = () =>
    new Product({ slug: "real-pen", name: "Real Pen", brand: "Carnet", categoryId: "cat_1", mrp: 120, salePrice: 100, stock: 50 }).save();
  const idOf = (card) => card.id ?? card._id;

  test("7.1 Test products exist hidden; only a tester sees them (home row + product page)", async () => {
    const [p10, p20] = await enableTestMode();
    assert.deepEqual([p10.salePrice, p20.salePrice], [10, 20]);
    assert.equal(p10.isActive, false, "test products are always stored hidden");

    const asTester = await productService.collections(USERS[TESTER]);
    assert.deepEqual(asTester.collections[0].products.slice(0, 2).map(idOf), [p10._id, p20._id]);
    const asStranger = await productService.collections(USERS[STRANGER]);
    assert.ok(!asStranger.collections.flatMap((c) => c.products).some((p) => idOf(p) === p10._id));
    const asGuest = await productService.collections(null);
    assert.ok(!asGuest.collections.flatMap((c) => c.products).some((p) => idOf(p) === p10._id));

    await productService.getProduct(p10._id, USERS[TESTER]);
    await assert.rejects(productService.getProduct(p10._id, USERS[STRANGER]), { code: "PRODUCT_NOT_FOUND" });
    await assert.rejects(productService.getProduct(p10._id, null), { code: "PRODUCT_NOT_FOUND" });
  });

  test("7.2 Turning Test Mode off hides them from the tester too", async () => {
    const [p10] = await enableTestMode();
    await enableTestMode({ enabled: false });
    await assert.rejects(productService.getProduct(p10._id, USERS[TESTER]), { code: "PRODUCT_NOT_FOUND" });
    await assert.rejects(cartService.addItem(TESTER, { productId: p10._id, qty: 1 }), { code: "PRODUCT_NOT_FOUND" });
  });

  test("7.3 Non-tester can't add a test product to the cart", async () => {
    const [p10] = await enableTestMode();
    await assert.rejects(cartService.addItem(STRANGER, { productId: p10._id, qty: 1 }), { code: "PRODUCT_NOT_FOUND" });
  });

  test("7.4 Test and real products can't be mixed in one cart", async () => {
    const [p10] = await enableTestMode();
    const pen = await realProduct();
    await cartService.addItem(TESTER, { productId: p10._id, qty: 1 });
    await assert.rejects(cartService.addItem(TESTER, { productId: pen._id, qty: 1 }), { code: "TEST_CART_MIXED" });
  });

  test("7.5 Cart shows Rs 10 with free delivery", async () => {
    const [p10] = await enableTestMode();
    const cart = await cartService.addItem(TESTER, { productId: p10._id, qty: 1 });
    assert.equal(cart.summary.delivery, 0);
    assert.equal(cart.summary.total, 10);
  });

  test("7.6 Full test order on Razorpay TEST keys: pay, cancel, refund; live account untouched", async () => {
    const [p10] = await enableTestMode({ gateway: "test" });
    const addr = await addressFor(TESTER);
    await cartService.addItem(TESTER, { productId: p10._id, qty: 1 });
    const placed = await orderService.placeOrder(TESTER, { addressId: addr._id, payment: { method: "online" } });

    assert.equal(placed.razorpay.keyId, "rzp_test_fakesandbox", "app must open checkout with the TEST key");
    assert.equal(placed.razorpay.amount, 1000, "Rs 10, no delivery charge");
    assert.equal(gwTest.orders.size, 1);
    assert.equal(gw.orders.size, 0, "nothing created on the live account");
    assert.equal(await reload(Order, placed.order.id), null, "no order before the payment");

    // A signature made with the LIVE secret must not verify a test order.
    const forged = customerPays(placed.razorpay.orderId, { g: gwTest });
    await assert.rejects(
      payment.verifyPayment(TESTER, { orderId: placed.order.id, razorpayOrderId: placed.razorpay.orderId, ...forged }),
      { code: "INVALID_SIGNATURE" },
    );
    assert.equal(await reload(Order, placed.order.id), null, "nor after a forged one");
    const pay = customerPays(placed.razorpay.orderId, { g: gwTest, secret: "fake_sandbox_secret" });
    const res = await payment.verifyPayment(TESTER, { orderId: placed.order.id, razorpayOrderId: placed.razorpay.orderId, ...pay });
    assert.equal(res.order.payment.status, "paid");
    const order = await reload(Order, placed.order.id);
    assert.equal(order.isTest, true);
    assert.equal(order.payment.gatewayMode, "test");
    assert.equal(order.delivery, 0);

    await orderService.cancelOrder(TESTER, order._id, { reason: "testing refunds" });
    const [refund] = await refundsFor(order._id);
    assert.ok(gwTest.refunds.has(refund.providerRefundId), "refund goes to the TEST account");
    assert.equal(gw.refunds.size, 0);

    // Test-account webhook (signed with the test webhook secret) settles it.
    const entity = { ...gwTest.refunds.get(refund.providerRefundId), status: "processed" };
    await sendWebhook("refund.processed", { refund: { entity } }, { secret: "fake_sandbox_webhook_secret" });
    assert.equal((await reload(Order, order._id)).payment.status, "refunded");
  });

  test("7.7 Test Mode on LIVE keys charges the real account (Rs 20) and refunds there", async () => {
    const p20 = (await enableTestMode({ gateway: "live" }))[1];
    const addr = await addressFor(TESTER);
    await cartService.addItem(TESTER, { productId: p20._id, qty: 1 });
    const placed = await orderService.placeOrder(TESTER, { addressId: addr._id, payment: { method: "online" } });
    assert.equal(placed.razorpay.keyId, "rzp_test_fakeflows"); // the primary key in this suite
    assert.equal(placed.razorpay.amount, 2000);
    const pay = customerPays(placed.razorpay.orderId);
    await payment.verifyPayment(TESTER, { orderId: placed.order.id, razorpayOrderId: placed.razorpay.orderId, ...pay });
    const order = await reload(Order, placed.order.id);
    assert.equal(order.isTest, true);
    assert.equal(order.payment.gatewayMode, null);
    await orderService.cancelOrder(TESTER, order._id, { reason: "x" });
    assert.equal(gw.refunds.size, 1);
    assert.equal(gwTest.refunds.size, 0);
  });

  test("7.8 Razorpay Test selected but test keys missing: refused before any stock moves", async () => {
    const [p10] = await enableTestMode({ gateway: "test" });
    const addr = await addressFor(TESTER);
    await cartService.addItem(TESTER, { productId: p10._id, qty: 1 });
    const savedKey = env.RAZORPAY_TEST_KEY_ID;
    env.RAZORPAY_TEST_KEY_ID = "";
    try {
      productIncs.length = 0;
      await assert.rejects(
        orderService.placeOrder(TESTER, { addressId: addr._id, payment: { method: "online" } }),
        { code: "TEST_GATEWAY_NOT_CONFIGURED" },
      );
      assert.equal(productIncs.length, 0);
      assert.equal(await Order.countDocuments({}), 0);
    } finally {
      env.RAZORPAY_TEST_KEY_ID = savedKey;
    }
  });

  test("7.9 Test orders are never sent to Shiprocket (auto, manual or return pickup)", async () => {
    const [p10] = await enableTestMode();
    const addr = await addressFor(TESTER);
    await cartService.addItem(TESTER, { productId: p10._id, qty: 1 });
    const placed = await orderService.placeOrder(TESTER, { addressId: addr._id, payment: { method: "cod" } });
    const order = await reload(Order, placed.order.id);
    assert.equal(order.isTest, true);
    // shipOrder/autoShip are mocked in this suite; their guard is covered in order/shipping.testmode.test.js.
    const ret = await Return.create({
      orderId: order._id, userId: TESTER, items: [{ orderItemId: order.items[0]._id, qty: 1 }],
      reason: "test", status: "approved", events: [],
    });
    await assert.rejects(returnFlow.bookShiprocketPickup(ret, order), { code: "TEST_ORDER_NOT_SHIPPABLE" });
  });

  test("7.10 A tester's normal order is a normal live order", async () => {
    await enableTestMode({ gateway: "test" });
    const pen = await realProduct();
    const addr = await addressFor(TESTER);
    await cartService.addItem(TESTER, { productId: pen._id, qty: 1 });
    const placed = await orderService.placeOrder(TESTER, { addressId: addr._id, payment: { method: "online" } });
    const pay = customerPays(placed.razorpay.orderId);
    await payment.verifyPayment(TESTER, { orderId: placed.order.id, razorpayOrderId: placed.razorpay.orderId, ...pay });
    const order = await reload(Order, placed.order.id);
    assert.equal(order.isTest, false);
    assert.equal(placed.razorpay.keyId, "rzp_test_fakeflows");
    assert.equal(gwTest.orders.size, 0);
  });
});

// ===========================================================================
// 8. Retrying a refund Razorpay rejected after a cancellation
// ===========================================================================

describe("8. Failed cancellation refund can be retried from the order page", () => {
  test("8.1 refund.failed after cancel: order page offers retry, retry refunds", async () => {
    const { order } = await paidOrder();
    await adminOrders.cancel(order._id, { reason: "Out of stock" }, fakeReq);
    const [first] = await refundsFor(order._id);
    // Razorpay hands a failed refund's amount back to the payment.
    gw.payments.get(gw.refunds.get(first.providerRefundId).payment_id).amount_refunded -= Math.round(first.amount * 100);
    await sendWebhook("refund.failed", refundEntity(first.providerRefundId, { status: "failed", error_description: "Card closed" }));

    let view = await adminOrders.getById(order._id);
    assert.equal(view.canRetryRefund, true);
    assert.equal(view.refunds[0].status, "failed");
    assert.equal(view.refunds[0].failureReason, "Card closed");

    gw.refundOutcome = "processed";
    view = await adminOrders.retryRefund(order._id, fakeReq);
    assert.equal(view.canRetryRefund, false);
    assert.equal(view.refunds[0].status, "processed");
    assert.equal(view.paymentStatus, "refunded");
    assert.equal(gw.refunds.size, 2);
    assert.ok(calls.audit.includes("order.refund_retry"));
  });

  test("8.2 Retry is refused while a refund is still pending", async () => {
    const { order } = await paidOrder();
    await adminOrders.cancel(order._id, { reason: "x" }, fakeReq);
    await assert.rejects(adminOrders.retryRefund(order._id, fakeReq), { code: "NOTHING_TO_RETRY" });
    assert.equal(gw.refunds.size, 1);
  });
});

// ===========================================================================
// 9. What the customer sees: canCancel / canReturn / refund, checkout branding,
//    the hourly Razorpay re-check, and admin return rows for test orders
// ===========================================================================

describe("9. Customer order view, checkout branding and the hourly re-check", () => {
  const DAY = 24 * 60 * 60 * 1000;
  const addressFor = (userId, phone = "9876543210") =>
    Address.create({
      userId, name: "Asha", phone, line1: "1 MG Road", city: "Godhra", state: "Gujarat", pincode: "389001",
    });
  const realProduct = () =>
    new Product({ slug: "real-pen", name: "Real Pen", brand: "Carnet", categoryId: "cat_1", mrp: 120, salePrice: 100, stock: 50 }).save();
  const markDelivered = async (order, daysAgo = 1) => {
    order.status = "delivered";
    order.timeline.push({ code: "delivered", label: "Delivered", at: new Date(Date.now() - daysAgo * DAY), done: true });
    await order.save();
    return order;
  };

  test("9.1 Razorpay checkout carries Carnet branding, order description and +91 contact", async () => {
    const pen = await realProduct();
    const addr = await addressFor(USER);
    await cartService.addItem(USER, { productId: pen._id, qty: 1 });
    const placed = await orderService.placeOrder(USER, { addressId: addr._id, payment: { method: "online" } });
    const r = placed.razorpay;
    assert.equal(r.name, "Carnet MMM");
    assert.equal(r.description, `Order #${placed.order.orderNumber}`);
    assert.equal(r.image, env.EMAIL_LOGO_URL);
    assert.ok(r.image.startsWith("https://"), "Razorpay needs an absolute https logo URL");
    assert.equal(r.prefill.contact, "+919876543210");
    // Existing fields unchanged.
    assert.ok(r.orderId && r.amount && r.currency && r.keyId);
    assert.equal(r.prefill.email, "asha@example.test");
    assert.equal(r.theme.color, "#E8A020");
    // A fresh unpaid order can be cancelled; there is nothing to refund yet.
    assert.equal(placed.order.canCancel, true);
    assert.equal(placed.order.canReturn, false);
    assert.equal(placed.order.refund, null);
  });

  test("9.2 Payment push names the order and the amount", async () => {
    const { order } = await paidOrder();
    const push = calls.push.find((n) => n.type === "payment_success");
    assert.equal(push.title, `Order #${order.orderNumber} placed`);
    assert.ok(push.body.startsWith(`Payment of ₹1,288.50 received for order #${order.orderNumber}`), push.body);
  });

  test("9.3 Cancel → refund 'initiated' → webhook processed with RRN → 'processed by Razorpay', never 'received'", async () => {
    const { order } = await paidOrder();
    let view = await orderService.getOrder(USER, order._id);
    assert.equal(view.canCancel, true);
    assert.equal(view.canReturn, false);
    assert.equal(view.refund, null);

    view = await orderService.cancelOrder(USER, order._id, { reason: "Changed my mind" });
    assert.equal(view.canCancel, false);
    assert.equal(view.refund.status, "initiated");
    assert.equal(view.refund.label, "Refund initiated");
    assert.equal(view.refund.amount, 1288.5);
    assert.ok(view.refund.initiatedAt && view.refund.expectedBy);
    assert.equal(view.refund.bankReference, null);

    const [refund] = await refundsFor(order._id);
    assert.ok(refund.statusCheckedAt, "creation is the first check");
    await sendWebhook(
      "refund.processed",
      refundEntity(refund.providerRefundId, { status: "processed", acquirer_data: { rrn: "633315837766" } }),
    );
    const saved = await reload(Refund, refund._id);
    assert.equal(saved.bankReference, "633315837766");
    assert.ok(saved.statusCheckedAt);
    assert.ok(saved.expectedBy > saved.processedAt, "expected-by is counted from processing");

    view = await orderService.getOrder(USER, order._id);
    assert.equal(view.refund.status, "processed");
    assert.equal(view.refund.label, "Refund processed by Razorpay — reaches your bank in 5–7 working days");
    assert.equal(view.refund.bankReference, "633315837766");
    assert.ok(view.refund.processedAt);
    assert.ok(!/received|credited/i.test(view.refund.label));
  });

  test("9.4 Refund rejected by Razorpay → 'Refund delayed — our team is on it'", async () => {
    const { order } = await paidOrder();
    await orderService.cancelOrder(USER, order._id, { reason: "x" });
    const [refund] = await refundsFor(order._id);
    await sendWebhook("refund.failed", refundEntity(refund.providerRefundId, { status: "failed", error_description: "Bank down" }));
    const view = await orderService.getOrder(USER, order._id);
    assert.equal(view.refund.status, "failed");
    assert.equal(view.refund.label, "Refund delayed — our team is on it");
  });

  test("9.5 canReturn: delivered inside the window, no open return", async () => {
    const { order } = await paidOrder();
    await markDelivered(order, 2);
    let view = await orderService.getOrder(USER, order._id);
    assert.equal(view.canReturn, true);
    assert.equal(view.canCancel, false);
    assert.ok(new Date(view.returnWindowEndsAt) > new Date());

    // Outside the 7-day window.
    const old = (await paidOrder()).order;
    await markDelivered(old, 8);
    view = await orderService.getOrder(USER, old._id);
    assert.equal(view.canReturn, false);

    // A rejected return puts the order back to delivered: may ask again.
    await Return.create({
      orderId: order._id, userId: USER, items: [{ orderItemId: order.items[0]._id, qty: 1 }],
      reason: "x", status: "rejected", events: [],
    });
    view = await orderService.getOrder(USER, order._id);
    assert.equal(view.canReturn, true);
  });

  test("9.6 canReturn is false while a return is open; list shows the return's stage", async () => {
    const { order, ret } = await deliveredWithReturn();
    const view = await orderService.getOrder(USER, order._id);
    assert.equal(view.canReturn, false);
    assert.equal(view.canCancel, false);

    const cod = await placeCodOrder();
    const list = await orderService.listOrders(USER, { limit: 20 });
    const row = list.data.find((o) => o.id === order._id);
    assert.equal(row.statusLabel, "Return Requested");
    assert.equal(row.canReturn, false);
    assert.equal(row.canCancel, false);
    assert.equal(row.refund, null);
    const codRow = list.data.find((o) => o.id === cod._id);
    assert.equal(codRow.canCancel, true);

    // Refunded return → list carries the refund and reads "Refund Processed".
    await adminReturns.approve(ret._id, {}, fakeReq);
    gw.refundOutcome = "processed";
    await adminReturns.refund(ret._id, { amount: 499 }, fakeReq);
    const after = (await orderService.listOrders(USER, { limit: 20 })).data.find((o) => o.id === order._id);
    assert.equal(after.statusLabel, "Refund Processed");
    assert.equal(after.refund.status, "processed");
    assert.equal(after.refund.amount, 499);
  });

  test("9.7 Hourly re-check settles a pending refund of any age from Razorpay's status", async () => {
    const { order } = await paidOrder();
    await orderService.cancelOrder(USER, order._id, { reason: "x" });
    const [refund] = await refundsFor(order._id);
    // Brand new (the 20-minute sync skips refunds under 2 minutes old).
    const rz = gw.refunds.get(refund.providerRefundId);
    rz.status = "processed";
    rz.acquirer_data = { arn: "ARN74638" };
    const r = await paymentRefundRecheck.handler({ params: {} });
    assert.equal(r.refundsSettled, 1);
    const saved = await reload(Refund, refund._id);
    assert.equal(saved.status, "processed");
    assert.equal(saved.bankReference, "ARN74638");
    assert.equal((await reload(Order, order._id)).payment.status, "refunded");
  });

  test("9.8 A still-pending refund stays 'initiated' and gets statusCheckedAt stamped", async () => {
    const { order } = await paidOrder();
    await orderService.cancelOrder(USER, order._id, { reason: "x" });
    const [refund] = await refundsFor(order._id);
    const before = refund.statusCheckedAt;
    await new Promise((res) => setTimeout(res, 5));
    await paymentRefundRecheck.handler({ params: {} });
    const saved = await reload(Refund, refund._id);
    assert.equal(saved.status, "pending");
    assert.ok(saved.statusCheckedAt > before, "re-check is recorded");
    assert.equal((await orderService.getOrder(USER, order._id)).refund.label, "Refund initiated");
  });

  test("9.9 Hourly re-check fills in a bank reference Razorpay added after processing", async () => {
    const { order } = await paidOrder();
    gw.refundOutcome = "processed";
    await orderService.cancelOrder(USER, order._id, { reason: "x" });
    const [refund] = await refundsFor(order._id);
    assert.equal(refund.status, "processed");
    assert.equal(refund.bankReference, null);
    gw.refunds.get(refund.providerRefundId).acquirer_data = { rrn: "111122223333" };
    const r = await paymentRefundRecheck.handler({ params: {} });
    assert.equal(r.referencesFilled, 1);
    assert.equal((await reload(Refund, refund._id)).bankReference, "111122223333");
  });

  test("9.10 Hourly re-check recovers a paid order stuck in pending_payment, never cancels", async () => {
    const paidStuck = await placeOnlineOrder();
    customerPays(paidStuck.rzpOrder.id); // paid at Razorpay, app never verified
    const unpaid = await placeOnlineOrder();
    const fresh = await placeOnlineOrder(); // under 15 minutes: not touched
    for (const o of [paidStuck.order, unpaid.order]) {
      o.placedAt = new Date(Date.now() - 20 * 60 * 1000);
      await o.save();
    }
    const r = await paymentRefundRecheck.handler({ params: {} });
    assert.equal(r.ordersChecked, 2);
    assert.equal(r.ordersRecovered, 1);
    const recovered = await reload(Order, paidStuck.order._id);
    assert.equal(recovered.payment.status, "paid");
    assert.equal(recovered.status, "placed");
    assert.equal((await reload(Order, unpaid.order._id)).status, "pending_payment", "unpaid is left for the expiry job");
    assert.equal((await reload(Order, fresh.order._id)).status, "pending_payment");
  });

  test("9.11 Razorpay unreachable: hourly re-check changes nothing", async () => {
    const { order } = await placeOnlineOrder();
    order.placedAt = new Date(Date.now() - 60 * 60 * 1000);
    await order.save();
    gw.fetchPaymentsFails = true;
    const r = await paymentRefundRecheck.handler({ params: {} });
    assert.equal(r.ordersUnreachable, 1);
    const saved = await reload(Order, order._id);
    assert.equal(saved.status, "pending_payment");
    assert.equal(saved.payment.status, "pending");
  });

  test("9.12 Admin return row: isTest, and no Shiprocket pickup offered for a test order", async () => {
    const real = await deliveredWithReturn();
    await adminReturns.approve(real.ret._id, {}, fakeReq);
    let view = await adminReturns.getById(real.ret._id);
    assert.equal(view.isTest, false);
    assert.ok(view.actions.includes("book_pickup"));

    const { order: testOrder, ret: testRet } = await deliveredWithReturn();
    testOrder.isTest = true;
    await testOrder.save();
    await adminReturns.approve(testRet._id, {}, fakeReq);
    view = await adminReturns.getById(testRet._id);
    assert.equal(view.isTest, true);
    assert.ok(!view.actions.includes("book_pickup"), "test orders are never shipped");
    assert.ok(view.actions.includes("mark_picked") && view.actions.includes("mark_received"));
  });

  test("9.13 Tracking response carries canCancel so the post-payment screen can cancel", async () => {
    const { getTracking } = await import("../order/tracking.controller.js");
    const { order } = await paidOrder();
    let body;
    const res = { status() { return this; }, json(b) { body = b; return this; } };
    await new Promise((resolve, reject) => {
      getTracking({ params: { id: order._id }, user: { id: USER } }, res, (err) => (err ? reject(err) : resolve()));
      setTimeout(resolve, 50);
    });
    assert.equal(body.canCancel, true);
    assert.equal(body.orderNumber, order.orderNumber);
    assert.equal(body.statusLabel, "Order Placed");
  });
});
