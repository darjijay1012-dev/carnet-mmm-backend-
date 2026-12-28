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
const { startOfShopDay } = await import("../../utils/shopDay.js");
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
      await refused("CHOICE_REQUIRED", "PATCH", `/v1/admin/inventory/${p.id}/stock`, { token: adminToken, body: { stock: 50 } });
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
      await c.refused("CHOICE_REQUIRED", "POST", "/cart/items", { productId: p.id, qty: 1 });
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
      await c.refusedCheckout("CHOICE_UNAVAILABLE", "cod");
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
  describe("E. Size, lines and other choices", () => {
    const SIZE = { key: "size", label: "Size", values: [{ value: "A4" }, { value: "A5" }] };
    const LINES = { key: "lines", label: "Lines", values: [{ value: "Single line" }, { value: "Double line" }] };
    const COLOUR = {
      key: "color", label: "Colour",
      values: [{ value: "Red", hex: "#D42B3C", images: [photo("red-1"), photo("red-2")] }, { value: "Blue", hex: "#2B5CD4", images: [photo("blue-1")] }],
    };
    const one = (size, lines, color, stock, over = {}) => ({
      type: "option", options: { size, lines, color }, stock,
      ...(size === "A4" ? { mrp: 200, salePrice: 150 } : { mrp: 120, salePrice: 90 }), ...over,
    });
    // A5 double line is not made in blue: that combination is simply not there.
    const register = (over = {}) => {
      n += 1;
      return admin("POST", "/products", {
        name: `Register ${n}`, brand: "Vision", category: category.name, slug: `register-${n}`, mrp: 200, salePrice: 150,
        status: "Active", kind: "book", optionGroups: [SIZE, LINES, COLOUR],
        variants: [
          one("A4", "Single line", "Red", 5), one("A4", "Double line", "Red", 4), one("A4", "Single line", "Blue", 3),
          one("A4", "Double line", "Blue", 0), one("A5", "Single line", "Red", 6), one("A5", "Double line", "Red", 2),
          one("A5", "Single line", "Blue", 1),
        ],
        ...over,
      });
    };
    const pick = (p, name) => p.variants.find((v) => v.value === name || v.name === name);

    test("E1 a book in 2 sizes, 2 line types and 2 colours is one product", async () => {
      const p = await register();
      assert.equal(p.kind, "book");
      assert.equal(p.hasChoices, true);
      assert.equal(p.stock, 21);
      assert.deepEqual([p.salePrice, p.mrp], [90, 120], "listed from its lowest price");
      assert.equal(p.imageUrl, photo("red-1"));
      const seen = await ok("GET", `/v1/products/${p.id}`);
      assert.deepEqual(seen.optionGroups.map((g) => [g.label, g.values.map((v) => v.value)]), [
        ["Size", ["A4", "A5"]], ["Lines", ["Single line", "Double line"]], ["Colour", ["Red", "Blue"]],
      ]);
      assert.deepEqual(seen.optionGroups[2].values[1], COLOUR.values[1]);
      assert.equal(seen.variants.length, 7);
      const v = pick(seen, "A4 · Single line · Blue");
      assert.deepEqual([v.options, v.salePrice, v.mrp, v.stock], [{ size: "A4", lines: "Single line", color: "Blue" }, 150, 200, 3]);
      assert.equal(pick(seen, "A5 · Double line · Blue"), undefined);
    });

    test("E2 the cart and the order say exactly which one, with its price and photo", async () => {
      const p = await register();
      const c = await customer();
      await c.refused("CHOICE_REQUIRED", "POST", "/cart/items", { productId: p.id, qty: 1 });
      await c.add(p.id, 2, pick(p, "A5 · Double line · Red").id);
      const cart = await c.add(p.id, 1, pick(p, "A4 · Single line · Blue").id);
      assert.deepEqual(cart.items.map((i) => [i.variantLabel, i.unitPrice, i.mrp, i.thumbnail, i.stock]), [
        ["A5 · Double line · Red", 90, 120, photo("red-1"), 2],
        ["A4 · Single line · Blue", 150, 200, photo("blue-1"), 3],
      ]);
      await c.refused("OUT_OF_STOCK", "POST", "/cart/items", { productId: p.id, qty: 1, variantId: pick(p, "A4 · Double line · Blue").id });

      const placed = await c.checkout();
      await c.cancel(placed);
      assert.equal(await stockOf(p.id), 21);
      const again = await c.checkout();
      await c.verify(again, pays(again.razorpay.orderId));
      assert.deepEqual([await stockOf(p.id, "A5 · Double line · Red"), await stockOf(p.id, "A4 · Single line · Blue"), await stockOf(p.id)], [0, 2, 18]);
      const order = await admin("GET", `/orders/${again.order.orderNumber}`);
      assert.deepEqual(order.items.map((i) => [i.variant, i.imageUrl]), [["A5 · Double line · Red", photo("red-1")], ["A4 · Single line · Blue", photo("blue-1")]]);
    });

    test("E3 one size and one line type is not a choice: bought straight away, and still named", async () => {
      const p = await single({
        kind: "book", optionGroups: [{ ...SIZE, values: [{ value: "A5" }] }, { ...LINES, values: [{ value: "Single line" }] }],
      });
      assert.equal(p.hasChoices, false);
      assert.equal(p.stock, 10);
      const c = await customer();
      const cart = await c.add(p.id, 1);
      assert.equal(cart.items[0].variantLabel, "A5 · Single line");
      const { order } = await c.checkout("cod");
      assert.equal((await c.as("GET", `/orders/${order.id}`)).items[0].variantLabel, "A5 · Single line");
      assert.equal(await stockOf(p.id), 9);
    });

    test("E4 a mistake is refused in words the owner can act on", async () => {
      const bad = async (words, optionGroups, variants) => {
        const r = await refused("VALIDATION_ERROR", "POST", "/v1/admin/products", {
          token: adminToken,
          body: { name: "X", brand: "X", category: category.name, slug: `bad-${(n += 1)}`, mrp: 200, salePrice: 150, optionGroups, variants },
        });
        assert.match(r.body.error?.message ?? r.body.message, words);
      };
      const v = (options, stock = 1) => ({ type: "option", options, stock });
      await bad(/stock for each size/i, [SIZE], []);
      await bad(/stock for A5, or take it off/, [SIZE], [v({ size: "A4" })]);
      await bad(/A4 is there twice/, [SIZE], [v({ size: "A4" }), v({ size: "A4" }), v({ size: "A5" })]);
      await bad(/choose its size/, [SIZE], [v({ size: "A3" })]);
      await bad(/doesn't match/, [SIZE, LINES], [v({ size: "A4" })]);
      await bad(/listed twice/, [{ ...SIZE, values: [{ value: "A4" }, { value: "a4" }] }], [v({ size: "A4" })]);
      await bad(/there twice/, [SIZE, { ...LINES, label: "Size" }], [v({ size: "A4", lines: "Single line" })]);
    });

    test("E5 adding sizes to a product already sold in colours keeps it in people's carts", async () => {
      const p = await colours();
      const [red, blue] = p.variants;
      const c = await customer();
      await c.add(p.id, 1, red.id);
      const edited = await admin("PATCH", `/products/${p.id}`, {
        images: [], optionGroups: [SIZE, COLOUR],
        variants: [
          { id: red.id, type: "option", options: { size: "A4", color: "Red" }, stock: 3, salePrice: 100 },
          { id: blue.id, type: "option", options: { size: "A4", color: "Blue" }, stock: 5, salePrice: 110 },
          { type: "option", options: { size: "A5", color: "Red" }, stock: 2, salePrice: 60 },
        ],
      });
      assert.equal(edited.variants[0].id, red.id);
      assert.equal(edited.variants[0].sku, red.sku, "a SKU the form doesn't show survives");
      assert.equal(edited.salePrice, 60);
      const cart = await c.as("GET", "/cart");
      assert.deepEqual([cart.items[0].variantLabel, cart.items[0].stock, cart.items[0].unitPrice], ["A4 · Red", 3, 100]);
      // And back to a single item: the cart line is that item again.
      const back = await admin("PATCH", `/products/${p.id}`, { optionGroups: [], variants: [], stock: 4, images: [photo("plain")] });
      assert.deepEqual([back.hasChoices, back.stock, back.images], [false, 4, [photo("plain")]]);
      assert.deepEqual((await c.as("GET", "/cart")).items.map((i) => [i.variantLabel, i.stock]), [[null, 4]]);
    });

    test("E6 a size taken off the shelf can't be ordered from an old cart", async () => {
      const p = await register();
      const c = await customer();
      await c.add(p.id, 1, pick(p, "A5 · Single line · Blue").id);
      await admin("PATCH", `/products/${p.id}`, {
        optionGroups: [{ ...SIZE, values: [{ value: "A4" }] }, LINES, COLOUR],
        variants: p.variants.filter((v) => v.options.size === "A4").map((v) => ({ id: v.id, type: "option", options: v.options, stock: v.stock, salePrice: v.salePrice, mrp: v.mrp })),
      });
      assert.equal((await c.as("GET", "/cart")).items[0].stock, 0);
      await c.refusedCheckout("CHOICE_UNAVAILABLE", "cod");
    });

    test("E7 inventory, copy, status switch and wishlist know about them", async () => {
      const p = await register();
      const v = pick(p, "A4 · Single line · Red");
      await refused("CHOICE_REQUIRED", "PATCH", `/v1/admin/inventory/${p.id}/stock`, { token: adminToken, body: { stock: 50 } });
      assert.equal((await admin("PATCH", `/inventory/${p.id}/stock`, { stock: 15, variantId: v.id })).stock, 31);
      const row = (await ok("GET", `/v1/admin/inventory?search=${encodeURIComponent(p.name)}`, { token: adminToken })).data[0];
      assert.deepEqual([row.choices.length, row.choices[0].name, row.choices[0].stock, row.choices[0].colorHex], [7, "A4 · Single line · Red", 15, "#D42B3C"]);
      const copy = await admin("POST", `/products/${p.id}/duplicate`);
      assert.deepEqual(copy.optionGroups, p.optionGroups);
      assert.ok(copy.variants.every((x) => !p.variants.some((o) => o.id === x.id)));
      const off = await admin("PATCH", `/products/${p.id}`, { status: "Draft" });
      assert.deepEqual(off.variants.map((x) => x.id), p.variants.map((x) => x.id));
      await admin("PATCH", `/products/${p.id}`, { status: "Active" });
      const c = await customer();
      await c.as("POST", "/wishlist", { productId: p.id });
      assert.equal((await c.as("POST", "/wishlist/move-all-to-cart")).items.length, 0);
      assert.equal((await c.as("GET", "/wishlist")).data.length, 1);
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

  // ════════════════════════════════════════════════════════════════════
  describe("G. Choices the shop makes up itself", () => {
    const COVER = { key: "own_1", label: "Cover", style: "list", note: "Hard lasts longer", values: [{ value: "Soft" }, { value: "Hard" }] };
    const NAME = { key: "own_9", label: "Name to print", note: "In English letters", max: 12 };
    const v = (options, stock) => ({ type: "option", options, stock });
    const diary = (over = {}) =>
      single({ stock: 0, optionGroups: [COVER], variants: [v({ own_1: "Soft" }, 6), v({ own_1: "Hard" }, 4)], textFields: [NAME], ...over });
    const shown = async (p) => (await ok("GET", `/v1/products/${p.id}`));

    test("G1 its name, look and explanation are kept, and reach the app", async () => {
      const p = await diary();
      const seen = await shown(p);
      assert.deepEqual([seen.optionGroups[0].label, seen.optionGroups[0].style, seen.optionGroups[0].note], ["Cover", "list", "Hard lasts longer"]);
      assert.deepEqual(seen.textFields, [{ key: "own_9", label: "Name to print", note: "In English letters", required: true, max: 12 }]);
      // Saved without saying how it looks: colours as dots, the rest as buttons.
      const plain = await shown(await colours());
      assert.deepEqual([plain.optionGroups[0].style, plain.textFields], ["colors", []]);
      const edited = await admin("PATCH", `/products/${p.id}`, { textFields: [] });
      assert.deepEqual([edited.textFields, edited.optionGroups[0].style], [[], "list"]);
    });

    test("G2 as many kinds of choice as a book can need", async () => {
      const groups = ["size", "lines", "pages", "color", "own_1", "own_2", "own_3"].map((key, i) => ({ key, label: `Choice ${i}`, values: [{ value: `${i}a` }, ...(i < 2 ? [{ value: `${i}b` }] : [])] }));
      const options = (a, b) => Object.fromEntries(groups.map((g, i) => [g.key, `${i}${i === 0 ? a : i === 1 ? b : "a"}`]));
      const p = await single({ stock: 0, optionGroups: groups, variants: [v(options("a", "a"), 1), v(options("b", "b"), 2)] });
      assert.deepEqual([p.optionGroups.length, p.stock], [7, 3]);
    });

    test("G3 the customer must write the name; two names are two lines sharing one stock", async () => {
      const p = await diary();
      const [soft, hard] = p.variants;
      const c = await customer();
      const add = (variantId, qty, texts) => c.as("POST", "/cart/items", { productId: p.id, variantId, qty, texts });
      const no = (code, body) => c.refused(code, "POST", "/cart/items", { productId: p.id, ...body });
      await no("CHOICE_REQUIRED", { variantId: hard.id, qty: 1 });
      await no("CHOICE_REQUIRED", { variantId: hard.id, qty: 1, texts: { own_9: "  \n " } });
      await add(hard.id, 1, { own_9: "  Ali\n Khan ", nonsense: "x" });
      await add(hard.id, 1, { own_9: "Zainab Fatima Begum" });
      let cart = await add(hard.id, 1, { own_9: "Ali Khan" });
      assert.deepEqual(cart.items.map((i) => [i.variantLabel, i.qty]), [["Hard · Name to print: Ali Khan", 2], ["Hard · Name to print: Zainab Fatim", 1]]);
      assert.deepEqual(cart.items[0].texts, [{ key: "own_9", label: "Name to print", value: "Ali Khan" }]);
      // Four hard ones in all, whoever's name is on them.
      await no("OUT_OF_STOCK", { variantId: hard.id, qty: 2, texts: { own_9: "Omar" } });
      await c.refused("OUT_OF_STOCK", "PATCH", `/cart/items/${cart.items[1].id}`, { qty: 3 });
      cart = await c.as("PATCH", `/cart/items/${cart.items[1].id}`, { qty: 2 });
      assert.equal(cart.items[1].qty, 2);
      await add(soft.id, 1, { own_9: "Ali Khan" });

      const { order } = await c.checkout("cod");
      const saved = await Order.findById(order.id).lean();
      assert.deepEqual(saved.items.map((i) => [i.variantLabel, i.qty]), [["Hard · Name to print: Ali Khan", 2], ["Hard · Name to print: Zainab Fatim", 2], ["Soft · Name to print: Ali Khan", 1]]);
      assert.equal((await admin("GET", `/orders/${order.id}`)).items[1].variant, "Hard · Name to print: Zainab Fatim");
      assert.deepEqual([await stockOf(p.id, "Hard"), await stockOf(p.id)], [0, 5]);
      // Buying again asks for nothing twice.
      await admin("PATCH", `/orders/${order.id}/status`, { status: "Cancelled" });
      const again = await c.as("POST", `/orders/${order.id}/reorder`);
      assert.deepEqual(again.items.map((i) => [i.texts[0].value, i.qty]), [["Ali Khan", 2], ["Zainab Fatim", 2], ["Ali Khan", 1]]);
    });

    test("G4 together never more than there is, also when stock went down meanwhile", async () => {
      const p = await diary();
      const hard = p.variants[1];
      const c = await customer();
      for (const own_9 of ["Ali", "Sara"]) await c.as("POST", "/cart/items", { productId: p.id, variantId: hard.id, qty: 2, texts: { own_9 } });
      await admin("PATCH", `/inventory/${p.id}/stock`, { stock: 3, variantId: hard.id });
      await c.refusedCheckout("OUT_OF_STOCK", "cod");
      assert.equal(await stockOf(p.id, "Hard"), 3);
    });

    test("G5 paying for one name leaves the other in the cart", async () => {
      const p = await diary();
      const c = await customer();
      const add = (own_9) => c.as("POST", "/cart/items", { productId: p.id, variantId: p.variants[0].id, qty: 1, texts: { own_9 } });
      await add("Ali");
      const placed = await c.checkout();
      await add("Sara");
      await c.verify(placed, pays(placed.razorpay.orderId));
      const cart = await c.as("GET", "/cart");
      assert.deepEqual(cart.items.map((i) => i.texts[0].value), ["Sara"]);
      assert.equal((await Order.findById(placed.order.id).lean()).items[0].texts[0].value, "Ali");
    });

    test("G6 a guest's text comes along at sign-in", async () => {
      const p = await diary();
      const c = await customer();
      const line = (own_9, qty) => ({ productId: p.id, variantId: p.variants[1].id, qty, texts: { own_9 } });
      const merged = await c.as("POST", "/cart/merge", { items: [line("Ali", 3), line("Sara", 3)] });
      const items = (merged.cart ?? merged).items;
      assert.deepEqual(items.map((i) => [i.texts[0].value, i.qty]), [["Ali", 3], ["Sara", 1]]);
    });

    test("G7 designs with pictures: the picture follows, and stands in for a photo", async () => {
      const design = { key: "own_2", label: "Design", style: "photos", values: [{ value: "Rose", images: [photo("rose")] }, { value: "Car", images: [photo("car")] }] };
      const p = await single({ stock: 0, images: [], optionGroups: [design], variants: [v({ own_2: "Rose" }, 2), v({ own_2: "Car" }, 2)] });
      assert.deepEqual([p.images, p.imageUrl], [[photo("rose")], photo("rose")]);
      const c = await customer();
      const cart = await c.add(p.id, 1, p.variants[1].id);
      assert.equal(cart.items[0].thumbnail, photo("car"));
      const own = await admin("PATCH", `/products/${p.id}`, { images: [photo("both")], optionGroups: [design], variants: p.variants.map((x) => ({ id: x.id, type: "option", options: x.options, stock: x.stock })) });
      assert.deepEqual(own.images, [photo("both")]);
      assert.deepEqual(own.variants.map((x) => x.id), p.variants.map((x) => x.id));
    });

    test("G8 what the shop made up once is offered again, with every value used", async () => {
      await single({ kind: "book", optionGroups: [{ ...COVER, label: "Binding", values: [{ value: "Spiral" }] }] });
      await single({ kind: "paper", optionGroups: [{ ...COVER, key: "own_4", label: "binding", values: [{ value: "Stitched" }, { value: "spiral" }] }], variants: [v({ own_4: "Stitched" }, 1), v({ own_4: "spiral" }, 1)] });
      const own = await admin("GET", "/products/own-choices");
      const binding = own.filter((x) => x.label.toLowerCase() === "binding");
      assert.equal(binding.length, 1);
      assert.deepEqual(binding[0].values.map((x) => x.value.toLowerCase()).sort(), ["spiral", "stitched"]);
      assert.deepEqual([...binding[0].kinds].sort(), ["book", "paper"]);
      assert.ok(own.some((x) => x.style === "text" && x.label === "Name to print"));
      assert.equal(own.some((x) => ["Size", "Colour"].includes(x.label)), false);
    });

    test("G9 mistakes are refused in plain words", async () => {
      const bad = async (words, over) => {
        const r = await refused("VALIDATION_ERROR", "POST", "/v1/admin/products", {
          token: adminToken,
          body: { name: "X", brand: "X", category: category.name, slug: `own-bad-${(n += 1)}`, mrp: 200, salePrice: 150, ...over },
        });
        assert.match(JSON.stringify(r.body), words);
      };
      await bad(/style/i, { optionGroups: [{ ...COVER, style: "wheel" }] });
      await bad(/there twice/, { textFields: [NAME, { ...NAME, key: "own_8" }] });
      await bad(/what the customer should write/, { textFields: [{ ...NAME, label: " " }] });
    });
  });

  // ════════════════════════════════════════════════════════════════════
  describe("F. The admin's cash on delivery page", () => {
    test("F1 opening it right after new cash orders shows them, by order number", async () => {
      const plain = await single({ stock: 50 });
      const c = await customer("Zainab");
      const placed = [];
      for (let i = 0; i < 3; i += 1) {
        await c.add(plain.id, 1);
        placed.push((await c.checkout("cod")).order);
      }
      // The page sends both at once, and refreshes while the first are running.
      const list = () => ok("GET", "/v1/admin/cod/orders?limit=100", { token: adminToken });
      const [first] = await Promise.all([list(), ok("GET", "/v1/admin/cod/summary", { token: adminToken }), list(), list()]);
      for (const o of placed) {
        assert.equal(first.data.filter((r) => r.orderId === o.id).length, 1);
        assert.equal(first.data.find((r) => r.orderId === o.id).orderNumber, o.orderNumber);
      }
      const find = async (q) => (await ok("GET", `/v1/admin/cod/orders?search=${encodeURIComponent(q)}`, { token: adminToken })).data;
      assert.deepEqual((await find(placed[1].orderNumber)).map((r) => r.orderId), [placed[1].id]);
      assert.deepEqual(await find("nobody (at all"), []);

      await admin("PATCH", `/cod/${placed[0].id}/confirm-collection`, { amount: placed[0].total });
      const row = (await find(placed[0].orderNumber))[0];
      assert.deepEqual([row.collectionStatus, row.collected, Boolean(row.collectedAt)], ["Collected", placed[0].total, true]);
    });

    test("F3 delivered is not paid: the cash is confirmed from the order, and then there is a bill", async () => {
      const plain = await single();
      const c = await customer("Zainab");
      await c.add(plain.id, 2);
      const { order } = await c.checkout("cod");
      await c.add(plain.id, 1);
      const { order: other } = await c.checkout("cod");
      const waiting = async () => (await admin("GET", "/cod/summary")).pendingCollection;

      const done = await admin("PATCH", `/orders/${order.id}/status`, { status: "Delivered" });
      assert.deepEqual([done.invoiceAvailable, done.invoiceUnavailableReason], [false, "PAYMENT_PENDING"]);
      // Straight from the order, with the cash page never opened for it.
      const row = await admin("PATCH", `/cod/${order.id}/confirm-collection`, { amount: order.total });
      assert.deepEqual([row.collectionStatus, row.collected], ["Collected", order.total]);
      const paid = await admin("GET", `/orders/${order.id}`);
      assert.deepEqual([paid.paymentStatus, paid.invoiceAvailable], ["paid", true]);

      // Delivered without saying so: still to collect. Cancelled: never will be.
      const before = await waiting();
      await admin("PATCH", `/orders/${other.id}/status`, { status: "Delivered" });
      assert.equal(await waiting(), before);
      await c.add(plain.id, 1);
      const { order: off } = await c.checkout("cod");
      assert.equal(await waiting(), before + off.total);
      await admin("PATCH", `/orders/${off.id}/status`, { status: "Cancelled" });
      assert.equal(await waiting(), before);
      const listed = (await ok("GET", "/v1/admin/cod/orders?limit=100", { token: adminToken })).data;
      assert.equal(listed.some((r) => r.orderId === off.id), false);
      assert.equal(listed.find((r) => r.orderId === other.id).collectionStatus, "Pending");
    });

    test("F2 today's sales are the same on the home page, its chart and the sales report", async () => {
      const plain = await single();
      const c = await customer("Zainab");
      await c.add(plain.id, 1);
      const { order } = await c.checkout("cod");
      const read = async () => {
        const [stats, chart, daily, kpis] = await Promise.all([
          admin("GET", "/dashboard/stats"), admin("GET", "/dashboard/revenue-chart?period=7D"),
          admin("GET", "/analytics/daily-revenue?period=7D"), admin("GET", "/analytics/kpis?period=7D"),
        ]);
        const sum = (rows, k) => rows.reduce((s, r) => s + r[k], 0);
        return { today: stats.todayRevenue, chart: chart.at(-1).revenue, report: daily.at(-1).current, before: chart.at(-2).revenue, week: [sum(chart, "revenue"), sum(daily, "current"), kpis.totalRevenue] };
      };
      const now = await read();
      assert.ok(now.today >= order.total);
      assert.deepEqual([now.chart, now.report], [now.today, now.today]);
      assert.deepEqual(now.week, [now.week[0], now.week[0], now.week[0]]);

      // One minute before midnight in India it was still yesterday.
      await Order.collection.updateOne({ _id: order.id }, { $set: { placedAt: new Date(startOfShopDay().getTime() - 60_000) } });
      const later = await read();
      assert.deepEqual([later.today, later.chart, later.before], [now.today - order.total, now.today - order.total, now.before + order.total]);
    });
  });
});
