import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

/**
 * Product colours and online checkout, end to end: the real HTTP API on a real
 * MongoDB. Only Razorpay is a stand-in.
 *
 * Uses a database of its own on THIS computer, created for the run and dropped
 * at the end; it refuses any other host, and is skipped when no local MongoDB
 * is running. The real `.env` is never read (scripts/test-env.mjs).
 *
 *   npm test
 *   TEST_MONGO_URI=mongodb://127.0.0.1:27018/?replicaSet=rs0 npm test   # with transactions, as in production
 */

const target = new URL(process.env.TEST_MONGO_URI ?? "mongodb://127.0.0.1:27017");
const DB = `carnet_test_${process.pid}_${Date.now()}`;
if (!["127.0.0.1", "localhost"].includes(target.hostname)) throw new Error("These tests only run on a local MongoDB");
target.pathname = `/${DB}`;

const here = path.dirname(fileURLToPath(import.meta.url));
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: path.resolve(here, "../../../.env.does-not-exist"),
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  MONGO_URI: target.href,
  CRON_ENABLED: "false",
  RAZORPAY_KEY_ID: "rzp_test_mongo",
  RAZORPAY_KEY_SECRET: "mongo_key_secret",
  RAZORPAY_WEBHOOK_SECRET: "mongo_webhook_secret",
});

const reachable = await mongoose
  .createConnection(target.href, { serverSelectionTimeoutMS: 1500 })
  .asPromise()
  .then((c) => c.close().then(() => true))
  .catch(() => false);

const { default: app } = await import("../../app.js");
const { connectDatabase } = await import("../../config/database.js");
const { runIndexMigrations } = await import("../../config/indexMigrations.js");
const rzp = await import("../../services/razorpay.service.js");
const { signAccessToken } = await import("../../utils/jwt.js");
const { default: Order } = await import("./order.model.js");
const { default: Checkout } = await import("./checkout.model.js");
const { default: Cart } = await import("../cart/cart.model.js");
const { default: Product } = await import("../product/product.model.js");
const { default: Category } = await import("../category/category.model.js");
const { default: Coupon, CouponUsage } = await import("../coupon/coupon.model.js");
const { default: User } = await import("../user/user.model.js");
const { default: Address } = await import("../address/address.model.js");
const { default: AdminUser } = await import("../admin/models/adminUser.model.js");
const { default: Settings, DEFAULT_SETTINGS } = await import("../admin/models/settings.model.js");
const { expireStalePayments, newOrderAlerts, paymentRefundRecheck } = await import("../../jobs/ops.jobs.js");
const { default: argon2 } = await import("argon2");

// ── A stand-in for Razorpay ─────────────────────────────────────────────
const gw = { orders: new Map(), payments: new Map(), seq: 0, down: false, refuseOrders: false };
rzp.__setClientForTests({
  orders: {
    create: async (o) => {
      if (gw.refuseOrders) throw Object.assign(new Error("bad gateway"), { statusCode: 502 });
      const order = { ...o, id: `order_T${(gw.seq += 1)}`, status: "created" };
      gw.orders.set(order.id, order);
      return order;
    },
    fetchPayments: async (id) => {
      if (gw.down) throw Object.assign(new Error("socket hang up"), { statusCode: 502 });
      return { items: [...gw.payments.values()].filter((p) => p.order_id === id) };
    },
  },
  payments: {
    fetch: async (id) => ({ ...gw.payments.get(id) }),
    refund: async (paymentId, { amount }) => ({ id: `rfnd_${paymentId}`, amount, status: "processed" }),
  },
});

/** The customer completes the payment page. Returns what the app is handed. */
const pays = (razorpayOrderId) => {
  const id = `pay_T${(gw.seq += 1)}`;
  const { amount, currency } = gw.orders.get(razorpayOrderId);
  gw.payments.set(id, {
    id, order_id: razorpayOrderId, amount, currency, status: "captured", method: "upi",
    created_at: Math.floor(Date.now() / 1000),
  });
  const razorpaySignature = createHmac("sha256", "mongo_key_secret").update(`${razorpayOrderId}|${id}`).digest("hex");
  return { razorpayOrderId, razorpayPaymentId: id, razorpaySignature };
};

// ── HTTP ────────────────────────────────────────────────────────────────
let server;
let base;
let adminToken;
let category;

const call = async (method, url, { token, body, headers } = {}) => {
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(body ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = text;
  try { json = JSON.parse(text); } catch { /* CSV */ }
  return { status: res.status, body: json };
};
const ok = async (...args) => {
  const r = await call(...args);
  assert.ok(r.status < 300, `${args[0]} ${args[1]} → ${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};
const refused = async (code, ...args) => {
  const r = await call(...args);
  assert.ok(r.status >= 400, `${args[0]} ${args[1]} should have been refused`);
  assert.equal(r.body.error?.code ?? r.body.code, code, JSON.stringify(r.body));
  return r;
};
const admin = async (method, url, body) => (await ok(method, `/v1/admin${url}`, { token: adminToken, body })).data;
let events = 0;
const webhook = (event, entity) => {
  const body = { id: `evt_${(events += 1)}`, event, payload: { payment: { entity } } };
  const signature = createHmac("sha256", "mongo_webhook_secret").update(JSON.stringify(body)).digest("hex");
  return ok("POST", "/v1/webhooks/razorpay", { body, headers: { "x-razorpay-signature": signature } });
};
const captured = (pay) => webhook("payment.captured", gw.payments.get(pay.razorpayPaymentId));

// ── Fixtures ────────────────────────────────────────────────────────────
let n = 0;
const customer = async (name = "Asha") => {
  n += 1;
  const user = await User.create({ email: `c${n}@example.test`, emailVerified: true, name, isProfileComplete: true });
  const address = await Address.create({
    userId: user._id, name, phone: "9876543210", line1: "1 Station Road", city: "Godhra", state: "Gujarat",
    pincode: "389001", isDefault: true,
  });
  const { token } = await signAccessToken(user._id);
  const as = (method, url, body) => ok(method, `/v1${url}`, { token, body });
  return {
    id: user._id,
    token,
    as,
    refused: (code, method, url, body) => refused(code, method, `/v1${url}`, { token, body }),
    add: (productId, qty = 1, variantId) => as("POST", "/cart/items", { productId, qty, ...(variantId ? { variantId } : {}) }),
    checkout: (method = "online") => as("POST", "/orders", { addressId: address._id, payment: { method } }),
    refusedCheckout: (code, method = "online") =>
      refused(code, "POST", "/v1/orders", { token, body: { addressId: address._id, payment: { method } } }),
    verify: (placed, pay) => as("POST", "/payments/verify", { orderId: placed.order.id, ...pay }),
    cancel: (placed) => as("POST", "/payments/cancel", { orderId: placed.order.id, reason: "Customer cancelled payment" }),
    orders: async (status = "all") => (await as("GET", `/orders?status=${status}`)).data,
  };
};
const photo = (name) => `https://cdn.example.test/${name}.jpg`;
const single = async (over = {}) => {
  n += 1;
  return admin("POST", "/products", {
    name: `Plain Book ${n}`, brand: "Vision", category: category.name, slug: `plain-${n}`, mrp: 120, salePrice: 100,
    stock: 10, images: [photo("plain")], imageUrl: photo("plain"), status: "Active", ...over,
  });
};
const colours = async (over = {}, variants) => {
  n += 1;
  return admin("POST", "/products", {
    name: `Colour Book ${n}`, brand: "Vision", category: category.name, slug: `colour-${n}`, mrp: 120, salePrice: 100,
    status: "Active",
    variants: variants ?? [
      { type: "color", value: "Red", colorHex: "#D42B3C", stock: 3, sku: `RED-${n}`, images: [photo("red-1"), photo("red-2")] },
      { type: "color", value: "Blue", colorHex: "#2B5CD4", stock: 5, sku: `BLUE-${n}`, salePrice: 110, images: [photo("blue-1")] },
    ],
    ...over,
  });
};
const stockOf = async (id, colour) => {
  const p = await Product.findById(id).lean();
  return colour ? p.variants.find((v) => v.name === colour).stock : p.stock;
};
const nothingOrdered = async (c) => {
  assert.equal(await Order.countDocuments({ userId: c.id }), 0, "nothing in the orders collection");
  for (const tab of ["all", "active", "cancelled"]) assert.deepEqual(await c.orders(tab), [], `customer's "${tab}" tab`);
};
const minutesAgo = (m) => new Date(Date.now() - m * 60 * 1000);

describe("Colours and online checkout on MongoDB", { skip: reachable ? false : "no local MongoDB running" }, () => {
  before(async () => {
    await connectDatabase();
    await runIndexMigrations();
    await Promise.all([Order.init(), Product.init(), Cart.init()]);
    await Settings.create({ _id: "GLOBAL", ...DEFAULT_SETTINGS, advanced: { ...DEFAULT_SETTINGS.advanced, apiRateLimit: 100000 } });
    await AdminUser.create({
      name: "Owner", email: "owner@example.test", role: "Super Admin", permissions: [], active: true,
      passwordHash: await argon2.hash("Local-Test-1"),
    });
    category = await Category.create({ name: "Books", slug: "books", subcategories: [] });
    server = http.createServer(app);
    await new Promise((r) => { server.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    const login = await ok("POST", "/v1/admin/auth/login", { body: { email: "owner@example.test", password: "Local-Test-1" } });
    adminToken = login.data.tokens?.accessToken ?? login.data.accessToken;
    assert.ok(adminToken);
  });
  after(async () => {
    server?.closeAllConnections();
    server?.close();
    assert.ok(mongoose.connection.name.startsWith("carnet_test_"));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(() => { gw.down = false; gw.refuseOrders = false; });

  // ════════════════════════════════════════════════════════════════════
  describe("A. The admin adds a product", () => {
    test("A1 a single product works as before", async () => {
      const p = await single();
      assert.equal(p.hasColors, false);
      assert.deepEqual(p.variants, []);
      assert.equal(p.stock, 10);
      const seen = await ok("GET", `/v1/products/${p.id}`);
      assert.deepEqual(seen.variants, []);
      assert.deepEqual(seen.images, [photo("plain")]);
    });

    test("A2 in colours: own photos, swatch, stock and price; the total is their sum", async () => {
      const p = await colours();
      assert.equal(p.hasColors, true);
      assert.equal(p.stock, 8);
      assert.deepEqual(p.images, [photo("red-1"), photo("red-2")], "listed with the first colour's photos");
      assert.equal(p.imageUrl, photo("red-1"));

      const seen = await ok("GET", `/v1/products/${p.id}`);
      assert.equal(seen.stock, 8);
      const [red, blue] = seen.variants;
      assert.deepEqual([red.type, red.name, red.colorHex, red.stock, red.salePrice], ["color", "Red", "#D42B3C", 3, 100]);
      assert.deepEqual(red.images, [photo("red-1"), photo("red-2")]);
      assert.deepEqual([blue.salePrice, blue.stock, blue.images], [110, 5, [photo("blue-1")]]);
      const listed = (await ok("GET", "/v1/products?limit=50")).data.find((x) => x.id === p.id);
      assert.equal(listed.variants.length, 2);
      assert.equal(listed.thumbnail, photo("red-1"));
    });

    test("A3 saving again keeps each colour's identity, through a rename and a reorder", async () => {
      const p = await colours();
      const [red, blue] = p.variants;
      const edited = await admin("PATCH", `/products/${p.id}`, {
        variants: [
          { ...blue, priceOffset: 0 },
          { ...red, value: "Crimson", salePrice: null },
          { type: "color", value: "Green", colorHex: "#117A47", stock: 2, images: [photo("green")] },
        ],
      });
      assert.deepEqual(edited.variants.map((v) => v.value), ["Blue", "Crimson", "Green"]);
      assert.equal(edited.variants[0].id, blue.id);
      assert.equal(edited.variants[1].id, red.id);
      assert.ok(![red.id, blue.id].includes(edited.variants[2].id));
      assert.equal(edited.stock, 10);
      assert.equal(edited.imageUrl, photo("blue-1"), "the new first colour is the cover");
    });

    test("A4 switching it off and on leaves the colours alone; a new price moves them along", async () => {
      const p = await colours();
      const off = await admin("PATCH", `/products/${p.id}`, { status: "Draft" });
      assert.deepEqual(off.variants, p.variants);
      const dearer = await admin("PATCH", `/products/${p.id}`, { salePrice: 105 });
      assert.deepEqual(dearer.variants.map((v) => v.salePrice), [105, 115]);
      assert.deepEqual(dearer.variants.map((v) => v.id), p.variants.map((v) => v.id));
    });

    test("A5 one product → colours → one product", async () => {
      const p = await single();
      const inColours = await admin("PATCH", `/products/${p.id}`, {
        images: [], variants: [{ type: "color", value: "Black", colorHex: "#000000", stock: 4, images: [photo("black")] }],
      });
      assert.equal(inColours.stock, 4);
      assert.deepEqual(inColours.images, [photo("black")]);
      const back = await admin("PATCH", `/products/${p.id}`, { variants: [], stock: 9, images: [photo("plain")], imageUrl: photo("plain") });
      assert.equal(back.hasColors, false);
      assert.equal(back.stock, 9);
      assert.deepEqual(back.images, [photo("plain")]);
    });

    test("A6 mistakes are refused", async () => {
      const bad = (variants) => refused("VALIDATION_ERROR", "POST", "/v1/admin/products", {
        token: adminToken,
        body: { name: "X", brand: "X", category: category.name, slug: `bad-${(n += 1)}`, mrp: 10, salePrice: 10, variants },
      });
      await bad([{ type: "color", value: "Red" }, { type: "color", value: "red" }]);
      await bad([{ type: "color", value: "Red", colorHex: "red" }]);
      await bad([{ type: "color", value: "Red" }, { type: "size", value: "A4" }]);
      await bad([{ type: "color", value: "" }]);
    });

    test("A7 a copy has colours of its own", async () => {
      const p = await colours();
      const copy = await admin("POST", `/products/${p.id}/duplicate`);
      assert.deepEqual(copy.variants.map((v) => v.value), ["Red", "Blue"]);
      assert.ok(copy.variants.every((v) => !p.variants.some((o) => o.id === v.id)));
    });

    test("A8 inventory: stock is set per colour, by hand or by CSV", async () => {
      const p = await colours();
      const [red, blue] = p.variants;
      await refused("COLOR_REQUIRED", "PATCH", `/v1/admin/inventory/${p.id}/stock`, { token: adminToken, body: { stock: 50 } });
      const set = await admin("PATCH", `/inventory/${p.id}/stock`, { stock: 7, variantId: red.id });
      assert.equal(set.stock, 12);
      assert.equal(await stockOf(p.id, "Red"), 7);
      const row = (await ok("GET", `/v1/admin/inventory?search=${encodeURIComponent(p.name)}`, { token: adminToken })).data[0];
      assert.deepEqual(row.colors.map((c) => [c.name, c.stock]), [["Red", 7], ["Blue", 5]]);

      const csv = await ok("POST", "/v1/admin/inventory/export", { token: adminToken });
      assert.ok(csv.includes(`${blue.sku},"${p.name} (Blue)"`), csv.slice(0, 400));
      const form = new FormData();
      form.append("file", new Blob([`sku,stock\n${blue.sku},20\nnope,1\n`], { type: "text/csv" }), "stock.csv");
      const res = await fetch(`${base}/v1/admin/inventory/import`, {
        method: "POST", headers: { authorization: `Bearer ${adminToken}` }, body: form,
      });
      const { data } = await res.json();
      assert.deepEqual([data.imported, data.failed], [1, 1]);
      assert.deepEqual([await stockOf(p.id, "Blue"), await stockOf(p.id)], [20, 27]);

      const plain = await single();
      assert.equal((await admin("PATCH", `/inventory/${plain.id}/stock`, { stock: 33 })).stock, 33);
    });
  });

  // ════════════════════════════════════════════════════════════════════
  describe("B. The customer buys a colour", () => {
    test("B1 the cart shows the chosen colour and its photo; two colours are two lines", async () => {
      const p = await colours();
      const [red, blue] = p.variants;
      const c = await customer();
      await c.refused("COLOR_REQUIRED", "POST", "/cart/items", { productId: p.id, qty: 1 });
      await c.add(p.id, 1, red.id);
      const cart = await c.add(p.id, 2, blue.id);
      assert.deepEqual(
        cart.items.map((i) => [i.variantLabel, i.thumbnail, i.unitPrice, i.qty, i.stock]),
        [["Red", photo("red-1"), 100, 1, 3], ["Blue", photo("blue-1"), 110, 2, 5]],
      );
      await c.refused("OUT_OF_STOCK", "POST", "/cart/items", { productId: p.id, qty: 3, variantId: red.id });
    });

    test("B2 cash on delivery: the order names the colour; stock moves for colour and total, and back", async () => {
      const p = await colours();
      const c = await customer();
      await c.add(p.id, 2, p.variants[1].id);
      const { order } = await c.checkout("cod");
      assert.equal(order.status, "placed");
      const [item] = (await c.as("GET", `/orders/${order.id}`)).items;
      assert.deepEqual([item.variantLabel, item.thumbnail, item.unitPrice, item.sku], ["Blue", photo("blue-1"), 110, p.variants[1].sku]);
      assert.deepEqual([await stockOf(p.id, "Blue"), await stockOf(p.id, "Red"), await stockOf(p.id)], [3, 3, 6]);
      assert.equal((await Product.findById(p.id).lean()).salesCount, 2);
      assert.equal((await c.as("GET", "/cart")).items.length, 0);
      const seen = await admin("GET", `/orders/${order.orderNumber}`);
      assert.deepEqual([seen.items[0].variant, seen.items[0].imageUrl], ["Blue", photo("blue-1")]);

      await c.as("POST", `/orders/${order.id}/cancel`, { reason: "Changed my mind" });
      assert.deepEqual([await stockOf(p.id, "Blue"), await stockOf(p.id)], [5, 8]);
    });

    test("B3 the admin cancelling puts the colour back too", async () => {
      const p = await colours();
      const c = await customer();
      await c.add(p.id, 1, p.variants[0].id);
      const { order } = await c.checkout("cod");
      assert.deepEqual([await stockOf(p.id, "Red"), await stockOf(p.id)], [2, 7]);
      await admin("PATCH", `/orders/${order.orderNumber}/status`, { status: "Cancelled", reason: "Out of stock" });
      assert.deepEqual([await stockOf(p.id, "Red"), await stockOf(p.id)], [3, 8]);
    });

    test("B4 a colour removed from the shop can't be ordered from an old cart", async () => {
      const p = await colours();
      const c = await customer();
      await c.add(p.id, 1, p.variants[0].id);
      await admin("PATCH", `/products/${p.id}`, { variants: [p.variants[1]] });
      const cart = await c.as("GET", "/cart");
      assert.deepEqual([cart.items[0].stock, cart.items[0].variantLabel], [0, null]);
      await c.refusedCheckout("COLOR_UNAVAILABLE", "cod");
      assert.equal(await stockOf(p.id), 5);
    });

    test("B6 moving a wishlist to the cart keeps what still needs a colour", async () => {
      const [p, plain] = [await colours(), await single()];
      const c = await customer();
      await c.as("POST", "/wishlist", { productId: p.id });
      await c.as("POST", "/wishlist", { productId: plain.id });
      const cart = await c.as("POST", "/wishlist/move-all-to-cart");
      assert.deepEqual(cart.items.map((i) => i.productId), [plain.id]);
      assert.deepEqual((await c.as("GET", "/wishlist")).data.map((x) => x.id), [p.id]);
    });

    test("B5 a guest cart from an older app gets a colour that is in stock", async () => {
      const p = await colours({}, [
        { type: "color", value: "Red", stock: 0, images: [] },
        { type: "color", value: "Blue", stock: 5, images: [photo("blue-1")] },
      ]);
      const c = await customer();
      const cart = await c.as("POST", "/cart/merge", { items: [{ productId: p.id, qty: 1 }] });
      assert.equal(cart.items[0].variantLabel, "Blue");
    });
  });

  // ════════════════════════════════════════════════════════════════════
  describe("C. Cancelling an online payment", () => {
    test("C1 cancelled: no order anywhere, the cart and coupon as they were, stock back", async () => {
      const p = await colours();
      const plain = await single();
      await Coupon.create({ code: "SAVE10", title: "Save", type: "flat", value: 10, expiresAt: new Date(Date.now() + 864e5) });
      const c = await customer();
      await c.add(p.id, 3, p.variants[0].id); // every red one
      await c.add(plain.id, 2);
      const cartBefore = await c.as("POST", "/cart/coupon", { code: "SAVE10" });
      const adminBefore = (await ok("GET", "/v1/admin/orders", { token: adminToken })).meta.total;

      const placed = await c.checkout();
      assert.equal(placed.razorpay.amount, Math.round(cartBefore.summary.total * 100));
      assert.equal(placed.order.status, "pending_payment");
      await nothingOrdered(c);
      assert.deepEqual([await stockOf(p.id, "Red"), await stockOf(p.id), await stockOf(plain.id)], [0, 5, 8], "set aside");
      // Still paying: the cart reads the same, their own units included.
      assert.deepEqual(await c.as("GET", "/cart"), cartBefore);

      const res = await c.cancel(placed);
      assert.deepEqual(res, { order: { id: placed.order.id, status: "cancelled", paymentStatus: "cancelled" }, restored: true });
      await nothingOrdered(c);
      assert.equal((await ok("GET", "/v1/admin/orders", { token: adminToken })).meta.total, adminBefore);
      assert.deepEqual(await c.as("GET", "/cart"), cartBefore, "same items, quantities, coupon and total");
      assert.deepEqual([await stockOf(p.id, "Red"), await stockOf(p.id), await stockOf(plain.id)], [3, 8, 10]);
      assert.equal(await CouponUsage.countDocuments({ userId: c.id }), 0);
      assert.equal((await Coupon.findOne({ code: "SAVE10" })).usedCount, 0);
      assert.equal((await Product.findById(p.id).lean()).salesCount, 0);

      await c.cancel(placed); // told twice: nothing more happens
      assert.equal(await stockOf(p.id), 8);
    });

    test("C2 then they pay on the second try: one order, with the coupon", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 2);
      await c.as("POST", "/cart/coupon", { code: "SAVE10" });
      await c.cancel(await c.checkout());
      const again = await c.checkout();
      const res = await c.verify(again, pays(again.razorpay.orderId));
      assert.deepEqual([res.order.status, res.order.payment.status], ["placed", "paid"]);
      assert.equal(await Order.countDocuments({ userId: c.id }), 1);
      assert.equal((await c.as("GET", "/cart")).items.length, 0);
      assert.equal((await c.as("GET", "/cart")).summary.appliedCouponCode, null);
      assert.equal(await CouponUsage.countDocuments({ userId: c.id, orderId: again.order.id }), 1);
      assert.equal(await stockOf(plain.id), 8);
      const [listed] = await c.orders();
      assert.equal(listed.orderNumber, again.order.orderNumber);
    });

    test("C3 or choose cash on delivery instead, without cancelling first", async () => {
      const plain = await single({ stock: 1 });
      const c = await customer();
      await c.add(plain.id, 1);
      await c.checkout(); // holds the last one
      const { order } = await c.checkout("cod");
      assert.equal(order.status, "placed");
      assert.equal(await stockOf(plain.id), 0);
      assert.equal(await Order.countDocuments({ userId: c.id }), 1);
      assert.equal((await c.as("GET", "/cart")).items.length, 0);
    });

    test("C4 the app is closed on the payment page: given up after 30 minutes, not before", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 4);
      const placed = await c.checkout();
      await expireStalePayments.handler({});
      assert.equal(await stockOf(plain.id), 6);
      await Checkout.collection.updateOne({ _id: placed.order.id }, { $set: { createdAt: minutesAgo(31) } });
      gw.down = true;
      await expireStalePayments.handler({});
      assert.equal(await stockOf(plain.id), 6, "Razorpay can't be asked: wait");
      gw.down = false;
      const r = await expireStalePayments.handler({});
      assert.equal(r.affected, 1);
      assert.equal(await stockOf(plain.id), 10);
      await nothingOrdered(c);
      assert.equal((await c.as("GET", "/cart")).items[0].qty, 4);
    });

    test("C5 Razorpay refuses to open the payment: nothing is held or lost", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 2);
      gw.refuseOrders = true;
      await c.refusedCheckout("PAYMENT_CREATE_FAILED");
      assert.equal(await stockOf(plain.id), 10);
      assert.equal(await Checkout.countDocuments({ userId: c.id }), 0);
      assert.equal((await c.as("GET", "/cart")).items[0].qty, 2);
    });

    test("C6 a failed card attempt is not an order, and can be retried on the same page", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 1);
      const placed = await c.checkout();
      await webhook("payment.failed", { id: "pay_x", order_id: placed.razorpay.orderId, status: "failed" });
      assert.equal((await c.as("GET", `/orders/${placed.order.id}`)).payment.status, "failed");
      await nothingOrdered(c);
      await c.verify(placed, pays(placed.razorpay.orderId));
      assert.equal(await Order.countDocuments({ userId: c.id }), 1);
    });

    test("C7 what older app versions ask for during a payment still answers", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 1);
      const placed = await c.checkout();
      const during = await c.as("GET", `/orders/${placed.order.id}`);
      assert.deepEqual([during.status, during.payment.status, during.orderNumber], ["pending_payment", "pending", placed.order.orderNumber]);
      assert.equal((await c.as("GET", `/orders/${placed.order.id}/tracking`)).currentStatus, "pending_payment");
      const cancelled = await c.as("POST", `/orders/${placed.order.id}/cancel`, { reason: "Changed my mind" });
      assert.equal(cancelled.status, "cancelled");
      assert.equal((await c.as("GET", `/orders/${placed.order.id}`)).payment.status, "cancelled");
      await nothingOrdered(c);
      assert.equal(await stockOf(plain.id), 10);
    });
  });

  // ════════════════════════════════════════════════════════════════════
  describe("D. The money arrives", () => {
    test("D1 app and webhook at the same moment: exactly one order", async () => {
      const p = await colours();
      const c = await customer();
      await c.add(p.id, 2, p.variants[1].id);
      const placed = await c.checkout();
      const pay = pays(placed.razorpay.orderId);
      await Promise.all([c.verify(placed, pay), captured(pay), captured(pay), c.verify(placed, pay)]);
      const orders = await Order.find({ userId: c.id }).lean();
      assert.equal(orders.length, 1);
      const [o] = orders;
      assert.equal(o._id, placed.order.id);
      assert.deepEqual([o.status, o.payment.status, o.payment.razorpayPaymentId, o.payment.gatewayMethod], ["placed", "paid", pay.razorpayPaymentId, "upi"]);
      assert.deepEqual([o.items[0].variantLabel, o.items[0].thumbnail], ["Blue", photo("blue-1")]);
      assert.deepEqual([await stockOf(p.id, "Blue"), await stockOf(p.id)], [3, 6], "taken once");
      assert.equal((await Product.findById(p.id).lean()).salesCount, 2, "counted once");
      const seen = await admin("GET", `/orders/${placed.order.orderNumber}`);
      assert.equal(seen.status, "Placed");
    });

    test("D2 a forged confirmation places nothing", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 1);
      const placed = await c.checkout();
      await c.refused("INVALID_SIGNATURE", "POST", "/payments/verify", {
        orderId: placed.order.id, razorpayOrderId: placed.razorpay.orderId, razorpayPaymentId: "pay_fake", razorpaySignature: "0".repeat(64),
      });
      await nothingOrdered(c);
    });

    test("D3 someone else can't see, confirm or cancel it", async () => {
      const plain = await single();
      const c = await customer();
      const other = await customer("Ravi");
      await c.add(plain.id, 1);
      const placed = await c.checkout();
      const pay = pays(placed.razorpay.orderId);
      await other.refused("ORDER_NOT_FOUND", "GET", `/orders/${placed.order.id}`);
      await other.refused("ORDER_NOT_FOUND", "POST", "/payments/verify", { orderId: placed.order.id, ...pay });
      await other.refused("ORDER_NOT_FOUND", "POST", "/payments/cancel", { orderId: placed.order.id });
      assert.equal(await stockOf(plain.id), 9);
    });

    test("D4 'cancelled' on the phone, but the bank did pay: they get their order", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 1);
      const placed = await c.checkout();
      pays(placed.razorpay.orderId);
      const res = await c.cancel(placed);
      assert.deepEqual([res.restored, res.order.paymentStatus, res.order.status], [false, "paid", "placed"]);
      assert.equal(await stockOf(plain.id), 9);
      assert.equal((await c.as("GET", "/cart")).items.length, 0);
    });

    test("D5 the bank confirms after they cancelled: the order is placed and stock taken again", async () => {
      const p = await colours();
      const c = await customer();
      await c.add(p.id, 1, p.variants[0].id);
      const placed = await c.checkout();
      await c.cancel(placed);
      assert.equal(await stockOf(p.id), 8);
      await captured(pays(placed.razorpay.orderId));
      const o = await Order.findById(placed.order.id).lean();
      assert.deepEqual([o.status, o.payment.status], ["placed", "paid"]);
      assert.deepEqual([await stockOf(p.id, "Red"), await stockOf(p.id)], [2, 7]);
      assert.equal((await c.as("GET", "/cart")).items.length, 0);
    });

    test("D6 the same with no webhook: the hourly check finds it", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 1);
      const placed = await c.checkout();
      await c.cancel(placed);
      pays(placed.razorpay.orderId);
      await paymentRefundRecheck.handler({});
      assert.equal((await Order.findById(placed.order.id).lean())?.payment.status, "paid");
    });

    test("D7 paid, app died, customer tries again: told so instead of charged twice", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 1);
      const placed = await c.checkout();
      pays(placed.razorpay.orderId);
      const r = await c.refusedCheckout("ALREADY_PAID");
      assert.match(r.body.error?.message ?? r.body.message, new RegExp(placed.order.orderNumber));
      assert.equal(await Order.countDocuments({ userId: c.id }), 1);
      assert.equal((await c.as("GET", "/cart")).items.length, 0);
      assert.equal(await stockOf(plain.id), 9);
    });

    test("D8 what was added to the cart meanwhile stays there", async () => {
      const [a, b] = [await single(), await single()];
      const c = await customer();
      await c.add(a.id, 1);
      const placed = await c.checkout();
      await c.add(a.id, 1);
      await c.add(b.id, 3);
      await c.verify(placed, pays(placed.razorpay.orderId));
      const { items } = await c.as("GET", "/cart");
      assert.deepEqual(items.map((i) => [i.productId, i.qty]), [[a.id, 1], [b.id, 3]]);
    });

    test("D9 an order number taken meanwhile does not cost them their order", async () => {
      const plain = await single();
      const c = await customer();
      const other = await customer("Ravi");
      await c.add(plain.id, 1);
      const placed = await c.checkout();
      await other.add(plain.id, 1);
      const { order } = await other.checkout("cod");
      await Order.collection.updateOne({ _id: order.id }, { $set: { orderNumber: placed.order.orderNumber } });
      await c.verify(placed, pays(placed.razorpay.orderId));
      const mine = await Order.findById(placed.order.id).lean();
      assert.equal(mine.payment.status, "paid");
      assert.notEqual(mine.orderNumber, placed.order.orderNumber);
      assert.equal(await stockOf(plain.id), 8);
    });

    test("D10 the admin is alerted when it is paid, and only then", async () => {
      const plain = await single();
      const c = await customer();
      await c.add(plain.id, 1);
      await newOrderAlerts.handler();
      const placed = await c.checkout();
      assert.equal((await newOrderAlerts.handler()).affected, 0);
      await c.verify(placed, pays(placed.razorpay.orderId));
      assert.equal((await newOrderAlerts.handler()).affected, 1);
    });

    test("D11 a paid order can be cancelled and refunded as before", async () => {
      const p = await colours();
      const c = await customer();
      await c.add(p.id, 1, p.variants[0].id);
      const placed = await c.checkout();
      await c.verify(placed, pays(placed.razorpay.orderId));
      const cancelled = await c.as("POST", `/orders/${placed.order.id}/cancel`, { reason: "Changed my mind" });
      assert.deepEqual([cancelled.status, cancelled.payment.status], ["cancelled", "refunded"]);
      assert.deepEqual([await stockOf(p.id, "Red"), await stockOf(p.id)], [3, 8]);
    });
  });
});
