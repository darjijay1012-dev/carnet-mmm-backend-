import { test, describe, beforeEach, after, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Bulk requests end to end — customer app, legacy bulk-inquiry endpoint and
 * admin Bulk Orders (quote → tax invoice → send → payment).
 *
 * Nothing here touches a network or a database: the real .env is never loaded
 * (scripts/test-env.mjs), Mongoose models keep their real schemas and
 * validation with the query statics served from an in-memory store, and mail,
 * push, Slack, object storage and audit are recorded mocks.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "..", "..");

// ---------------------------------------------------------------------------
// Side-effect modules → recorded mocks
// ---------------------------------------------------------------------------

const calls = { mail: [], push: [], adminAlerts: [], audit: [], uploads: [], slack: [] };
const exportNames = (rel) =>
  [...readFileSync(path.join(src, rel), "utf8").matchAll(/^export (?:async )?(?:const|function|let|class) (\w+)/gm)].map(
    (m) => m[1],
  );
const mockModule = (rel, overrides = {}) => {
  const named = Object.fromEntries(exportNames(rel).map((n) => [n, async () => null]));
  Object.assign(named, overrides);
  mock.module(pathToFileURL(path.join(src, rel)).href, { namedExports: named, defaultExport: named });
};

const USERS = {
  usr_1: { _id: "usr_1", name: "Asha Patel", email: "asha@example.test", phone: "+919800000001" },
  usr_2: { _id: "usr_2", name: "Ravi Shah", email: "ravi@example.test", phone: null },
};

mockModule("modules/notification/notification.service.js", { enqueue: async (n) => calls.push.push(n) });
mockModule("modules/admin/notifications/notifications.service.js", {
  createAdminNotification: async (n) => calls.adminAlerts.push(n),
});
mockModule("services/mail.service.js", {
  isMailConfigured: () => true,
  sendMail: async (m) => {
    calls.mail.push(m);
    return { sent: true };
  },
});
mockModule("services/slack.service.js", { notifySlack: async (t) => calls.slack.push(t) });
mockModule("services/s3.service.js", {
  uploadPrivateBuffer: async ({ key, body }) => {
    calls.uploads.push({ key, size: body.length });
    return { key };
  },
  // No storage credentials in tests: presigning fails, so links stream the PDF.
  presignGet: async () => {
    throw new Error("no storage in tests");
  },
  getPrivateObjectBuffer: async () => {
    throw new Error("no storage in tests");
  },
});
mockModule("modules/admin/models/auditLog.model.js", { writeAudit: async (a) => calls.audit.push(a) });
mockModule("middlewares/auth.middleware.js", {
  requireAuth: (req, res, next) => {
    const u = USERS[req.header("x-test-user")];
    if (!u) return res.status(401).json({ error: { code: "MISSING_TOKEN" } });
    req.user = { ...u, id: u._id };
    next();
  },
  optionalAuth: (req, _res, next) => {
    const u = USERS[req.header("x-test-user")];
    if (u) req.user = { ...u, id: u._id };
    next();
  },
});
mockModule("modules/admin/admin.middleware.js", {
  requireAdmin: (req, _res, next) => {
    req.admin = { id: "adm_1", name: "Store Admin", role: "admin" };
    next();
  },
  requirePerms: () => (_req, _res, next) => next(),
});

// ---------------------------------------------------------------------------
// Imports (after the mocks)
// ---------------------------------------------------------------------------

const { default: express } = await import("express");
const { default: BulkInquiry } = await import("./bulkInquiry.model.js");
const { default: Category } = await import("../category/category.model.js");
const { default: Product } = await import("../product/product.model.js");
const { default: User } = await import("../user/user.model.js");
const { default: Counter } = await import("../order/counter.model.js");
const { default: Address } = await import("../address/address.model.js");
const { default: Settings } = await import("../admin/models/settings.model.js");
const { default: TestModeConfig } = await import("../testMode/testMode.model.js");
const { invalidateTestMode } = await import("../testMode/testMode.service.js");
const { fyYearFor } = await import("../order/invoice.service.js");
const { signInvoiceToken } = await import("./bulkRequest.invoice.js");
const { default: bulkRequestRoutes } = await import("./bulkRequest.routes.js");
const { default: bulkInquiryRoutes } = await import("./bulkInquiry.routes.js");
const { default: adminBulkRoutes } = await import("../admin/bulkOrders/bulkOrders.routes.js");
const { default: errorHandler } = await import("../../middlewares/error.middleware.js");
const { default: adminErrorHandler } = await import("../admin/admin.error.js");

// ---------------------------------------------------------------------------
// In-memory Mongoose store (real schemas and validation)
// ---------------------------------------------------------------------------

const stores = new Map();
const productWrites = [];

const getPath = (obj, p) => p.split(".").reduce((v, k) => (v == null ? undefined : v[k]), obj);
const same = (a, b) => (a ?? null) === (b ?? null) || String(a) === String(b);
const matchValue = (actual, cond) => {
  if (cond instanceof RegExp) return actual != null && cond.test(String(actual));
  if (cond && typeof cond === "object" && !(cond instanceof Date) && Object.keys(cond).some((k) => k.startsWith("$"))) {
    return Object.entries(cond).every(([op, v]) => {
      switch (op) {
        case "$in": return v.some((x) => same(actual, x));
        case "$nin": return !v.some((x) => same(actual, x));
        case "$ne": return !same(actual, v);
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
  skip(n) { this.skipN = n; return this; }
  select() { return this; }
  session() { return this; }
  lean() { this.isLean = true; return this; }
  catch(fn) { return this.then(undefined, fn); }
  then(ok, fail) {
    return (async () => {
      let r = await this.run(this);
      if (Array.isArray(r) && this.sortSpec) {
        const [[key, dir]] = Object.entries(this.sortSpec);
        r = [...r].sort((a, b) => (getPath(a, key) > getPath(b, key) ? dir : -dir));
      }
      if (Array.isArray(r) && this.skipN) r = r.slice(this.skipN);
      if (Array.isArray(r) && this.limitN) r = r.slice(0, this.limitN);
      return r;
    })().then(ok, fail);
  }
}

const installStore = (Model) => {
  const rows = new Map();
  stores.set(Model.modelName, rows);
  const snap = (doc) => structuredClone(doc.toObject({ depopulate: true, virtuals: false, transform: false }));
  const out = (obj, q) => (obj == null ? null : q?.isLean ? structuredClone(obj) : Model.hydrate(structuredClone(obj)));
  const all = () => [...rows.values()];
  let tick = Date.now();
  Model.prototype.save = async function save() {
    await this.validate();
    if (Model.schema.path("createdAt")) {
      if (!this.createdAt) this.createdAt = new Date((tick += 1000));
      this.updatedAt = new Date();
    }
    rows.set(String(this._id), snap(this));
    return this;
  };
  const applyUpdate = (doc, update) => {
    for (const [k, v] of Object.entries(update.$set ?? {})) doc.set(k, v);
    for (const [k, v] of Object.entries(update.$inc ?? {})) doc.set(k, (doc.get(k) ?? 0) + v);
  };
  Model.findOne = (filter) => new FakeQuery((q) => {
    let r = all().filter((x) => matches(x, filter));
    if (q.sortSpec) {
      const [[key, dir]] = Object.entries(q.sortSpec);
      r = r.sort((a, b) => (getPath(a, key) > getPath(b, key) ? dir : -dir));
    }
    return out(r[0], q);
  });
  Model.findById = (id) => new FakeQuery((q) => out(rows.get(String(id)), q));
  Model.find = (filter = {}) => new FakeQuery((q) => all().filter((r) => matches(r, filter)).map((r) => out(r, q)));
  Model.countDocuments = async (filter = {}) => all().filter((r) => matches(r, filter)).length;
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
  return rows;
};

installStore(BulkInquiry);
installStore(Category);
installStore(Product);
installStore(User);
installStore(Counter);
installStore(TestModeConfig);
installStore(Address);
for (const fn of ["updateOne", "updateMany", "bulkWrite", "findOneAndUpdate", "deleteOne"]) {
  Product[fn] = async (...args) => {
    productWrites.push({ fn, args });
    return { modifiedCount: 0 };
  };
}
Settings.findById = () => new FakeQuery(() => null); // store defaults: home state Gujarat, GST 18%

const resetAll = async () => {
  for (const rows of stores.values()) rows.clear();
  for (const k of Object.keys(calls)) calls[k].length = 0;
  productWrites.length = 0;
  for (const u of Object.values(USERS)) await new User({ ...u, emailVerified: true }).save();
  await new Category({ _id: "cat_nb", slug: "notebooks", name: "Notebooks", icon: "book", featuredBanner: { imageUrl: "https://cdn.test/nb.png" } }).save();
  await new Category({ _id: "cat_pen", slug: "pens", name: "Pens", icon: "pen" }).save();
  await new Product({
    _id: "p_reg", name: "A4 Register 200pg", slug: "a4-register", brand: "Carnet", sku: "REG-1", mrp: 150, salePrice: 118,
    stock: 40, categoryId: "cat_nb", hsnCode: "4820", gstRate: 12, isActive: true,
  }).save().catch(async () => {
    // Product schema may require more fields; fall back to a raw row.
    stores.get("Product").set("p_reg", { _id: "p_reg", name: "A4 Register 200pg", hsnCode: "4820", gstRate: 12, stock: 40 });
  });
  stores.get("Product").set("p_nogst", { _id: "p_nogst", name: "Sketch pens set", hsnCode: null, gstRate: null, stock: 7 });
  // Products a customer can ask for by id (no price is ever shown back).
  const prod = (row) => stores.get("Product").set(row._id, { isActive: true, isTest: false, images: [], thumbnail: null, salePrice: 10, ...row });
  prod({ _id: "p_pen", name: "Gel Pen Blue", brand: "Cello", categoryId: "cat_pen", thumbnail: "https://cdn.test/pen-thumb.png", images: ["https://cdn.test/pen-1.png"] });
  prod({ _id: "p_book", name: "Long Notebook 172pg", brand: "Classmate", categoryId: "cat_nb", images: ["https://cdn.test/book-1.png"] });
  prod({ _id: "p_old", name: "Retired Ruler", brand: "Camel", categoryId: "cat_pen", isActive: false });
  prod({ _id: "p_test", name: "Test Product ₹10", brand: "Carnet Test", categoryId: "cat_test_mode", isActive: false, isTest: true });
  // Test Mode on, Ravi is a tester.
  await new TestModeConfig({ _id: "GLOBAL", enabled: true, testerEmails: ["ravi@example.test"] }).save();
  invalidateTestMode();
};

// ---------------------------------------------------------------------------
// HTTP harness
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json());
app.use("/v1/bulk-requests", bulkRequestRoutes);
app.use("/v1/bulk-inquiries", bulkInquiryRoutes);
app.use("/v1/admin/bulk-orders", adminBulkRoutes, adminErrorHandler);
app.use(errorHandler);
const server = app.listen(0);
const base = `http://127.0.0.1:${server.address().port}`;
after(() => server.close());

const call = async (method, url, { user, body } = {}) => {
  const res = await fetch(base + url, {
    method,
    redirect: "manual",
    headers: { "content-type": "application/json", ...(user ? { "x-test-user": user } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const type = res.headers.get("content-type") ?? "";
  const payload = type.includes("json") ? await res.json() : Buffer.from(await res.arrayBuffer());
  return { status: res.status, body: payload, headers: res.headers };
};
const admin = (method, url, body) => call(method, `/v1/admin/bulk-orders${url}`, { body });
const createAsAsha = (body = {}) =>
  call("POST", "/v1/bulk-requests", {
    user: "usr_1",
    body: { businessName: "Shree Vidyalaya", email: "Office@Vidyalaya.test", phone: "98765 43210", items: [{ categoryId: "cat_nb", qty: 500 }, { customName: "Whiteboard markers", qty: 40 }], notes: "Need before June", ...body },
  });
const GUJARAT = { line1: "Station Road", city: "Godhra", state: "Gujarat", pincode: "389001" };
const BUYER_GSTIN = "24ABCDE1234F1Z5";

/** A request with billing + quote: 10 × ₹118 @18% (₹1,180 incl. ₹180 GST). */
const quotedRequest = async ({ state = "Gujarat" } = {}) => {
  const { body: r } = await createAsAsha();
  await admin("PATCH", `/${r.id}`, { billing: { gstin: BUYER_GSTIN, address: { ...GUJARAT, state } } });
  await admin("PUT", `/${r.id}/quote`, { lines: [{ name: "Long notebook", hsnCode: "4820", gstRate: 18, qty: 10, unitPrice: 118 }] });
  return r.id;
};

beforeEach(resetAll);

// ---------------------------------------------------------------------------
// Customer API
// ---------------------------------------------------------------------------

describe("customer: POST /v1/bulk-requests", () => {
  test("creates a request: number, category snapshot, phone normalised, billing seeded, alerts", async () => {
    const res = await createAsAsha();
    assert.equal(res.status, 201);
    const r = res.body;
    assert.match(r.requestNumber, /^BLK-\d{6}$/);
    assert.equal(r.status, "received");
    assert.equal(r.statusLabel, "New request");
    assert.equal(r.phone, "+919876543210");
    assert.equal(r.email, "office@vidyalaya.test");
    assert.equal(r.quote, null);
    assert.equal(r.invoice, null);
    assert.deepEqual(r.payment, { status: "unpaid" });
    assert.equal(r.items.length, 2);
    assert.deepEqual(
      { ...r.items[0], id: undefined },
      { id: undefined, kind: "category", categoryId: "cat_nb", name: "Notebooks", icon: "book", imageUrl: "https://cdn.test/nb.png", qty: 500 },
    );
    assert.equal(r.items[1].kind, "custom");
    assert.equal(r.items[1].name, "Whiteboard markers");

    const stored = stores.get("BulkInquiry").get(r.id);
    assert.equal(stored.userId, "usr_1");
    assert.equal(stored.billing.contactName, "Asha Patel");
    assert.equal(stored.billing.businessName, "Shree Vidyalaya");
    assert.equal(stored.billing.email, "office@vidyalaya.test");
    assert.equal(stored.billing.phone, "+919876543210");
    assert.equal(stored.institution, "Shree Vidyalaya"); // legacy columns kept filled

    await new Promise((r2) => setImmediate(r2));
    assert.equal(calls.adminAlerts[0].title, `New bulk request ${r.requestNumber} — Shree Vidyalaya`);
    assert.equal(calls.adminAlerts[0].link, `/bulk-orders/${r.id}`);
    assert.equal(calls.push.length, 1);
    assert.equal(calls.push[0].userId, "usr_1");
    assert.equal(calls.push[0].type, "bulk_request");
    assert.equal(calls.push[0].deepLink, `/bulk-requests/${r.id}`);
    assert.match(calls.push[0].body, new RegExp(`Bulk request ${r.requestNumber} received — we'll send you a quote soon`));
  });

  test("billing address is filled from the customer's saved address (for the GST place of supply)", async () => {
    await new Address({
      userId: "usr_1", name: "Asha Patel", phone: "+919876543210", line1: "Station Road", city: "Godhra",
      state: "Gujarat", pincode: "389001", isDefault: true,
    }).save();
    const res = await createAsAsha();
    assert.equal(res.status, 201);
    const stored = stores.get("BulkInquiry").get(res.body.id);
    assert.equal(stored.billing.address.state, "Gujarat");
    assert.equal(stored.billing.address.city, "Godhra");
    assert.equal(stored.billing.address.pincode, "389001");
  });

  test("request numbers are sequential", async () => {
    const a = (await createAsAsha()).body.requestNumber;
    const b = (await createAsAsha()).body.requestNumber;
    assert.equal(Number(b.slice(4)), Number(a.slice(4)) + 1);
  });

  test("validation: businessName / email required, line rules, unknown category", async () => {
    const bad = async (body, field) => {
      const res = await createAsAsha(body);
      assert.equal(res.status, 400, JSON.stringify(res.body));
      if (field) assert.equal(res.body.error.field, field);
      return res.body.error;
    };
    await bad({ businessName: undefined }, "businessName");
    await bad({ businessName: "X" }, "businessName");
    await bad({ email: undefined }, "email");
    await bad({ email: "not-an-email" }, "email");
    await bad({ items: [] }, "items");
    await bad({ items: [{ categoryId: "cat_nb", customName: "Both", qty: 1 }] });
    await bad({ items: [{ qty: 5 }] });
    await bad({ items: [{ customName: "Pens", qty: 0 }] });
    await bad({ items: [{ customName: "Pens", qty: 100001 }] });
    await bad({ items: [{ customName: "Pens", qty: 2.5 }] });
    await bad({ items: Array.from({ length: 51 }, () => ({ customName: "Pens", qty: 1 })) }, "items");
    await bad({ notes: "x".repeat(1001) }, "notes");
    await bad({ phone: "12ab" }, "phone");
    const e = await bad({ items: [{ categoryId: "cat_missing", qty: 5 }] }, "items.0.categoryId");
    assert.equal(e.code, "CATEGORY_NOT_FOUND");
    assert.equal(stores.get("BulkInquiry").size, 0);
  });

  test("requires sign-in", async () => {
    const res = await call("POST", "/v1/bulk-requests", { body: { businessName: "Acme", email: "a@b.test", items: [{ customName: "Pens", qty: 1 }] } });
    assert.equal(res.status, 401);
  });
});

describe("customer: product lines", () => {
  const ask = (items, user = "usr_1") =>
    call("POST", "/v1/bulk-requests", { user, body: { businessName: "Shree Vidyalaya", email: "office@vidyalaya.test", items } });

  test("a product line snapshots name, brand, image and category — never a price", async () => {
    const res = await ask([{ productId: "p_pen", qty: 300 }, { productId: "p_book", qty: 50 }]);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const [pen, book] = res.body.items;
    assert.ok(pen.id);
    assert.deepEqual(
      { ...pen, id: undefined },
      { id: undefined, kind: "product", productId: "p_pen", categoryId: "cat_pen", name: "Gel Pen Blue", brand: "Cello", icon: null, imageUrl: "https://cdn.test/pen-thumb.png", qty: 300 },
    );
    assert.equal(book.imageUrl, "https://cdn.test/book-1.png"); // no thumbnail → first image
    assert.ok(!JSON.stringify(res.body).includes("salePrice"));

    const stored = stores.get("BulkInquiry").get(res.body.id);
    const it = stored.items[0];
    assert.equal(it.kind, "product");
    assert.equal(it.productId, "p_pen");
    assert.equal(it.productName, "Gel Pen Blue");
    assert.equal(it.productBrand, "Cello");
    assert.equal(it.productImageUrl, "https://cdn.test/pen-thumb.png");
    assert.equal(it.productCategoryId, "cat_pen");
    assert.equal(stored.productsNeeded, "Gel Pen Blue × 300, Long Notebook 172pg × 50");
    assert.equal(stored.quantity, "350");

    // The snapshot survives the product being renamed later.
    stores.get("Product").set("p_pen", { ...stores.get("Product").get("p_pen"), name: "Gel Pen Blue v2" });
    assert.equal((await call("GET", `/v1/bulk-requests/${res.body.id}`, { user: "usr_1" })).body.items[0].name, "Gel Pen Blue");
  });

  test("unknown or inactive products are rejected with the line's field", async () => {
    const missing = await ask([{ productId: "p_missing", qty: 5 }]);
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, "PRODUCT_NOT_FOUND");
    assert.equal(missing.body.error.field, "items.0.productId");

    const inactive = await ask([{ productId: "p_pen", qty: 5 }, { productId: "p_old", qty: 5 }]);
    assert.equal(inactive.status, 400);
    assert.equal(inactive.body.error.code, "PRODUCT_NOT_FOUND");
    assert.equal(inactive.body.error.field, "items.1.productId");

    // Exactly one of productId / categoryId / customName per line.
    assert.equal((await ask([{ productId: "p_pen", categoryId: "cat_pen", qty: 5 }])).status, 400);
    assert.equal((await ask([{ productId: "p_pen", customName: "Pens", qty: 5 }])).status, 400);
    assert.equal((await ask([{ productId: "p_pen", qty: 0 }])).status, 400);
    assert.equal(stores.get("BulkInquiry").size, 0);
  });

  test("a test product only for a tester, and only while Test Mode is on", async () => {
    const asha = await ask([{ productId: "p_test", qty: 2 }], "usr_1");
    assert.equal(asha.status, 400);
    assert.equal(asha.body.error.code, "PRODUCT_NOT_FOUND");

    const ravi = await ask([{ productId: "p_test", qty: 2 }], "usr_2");
    assert.equal(ravi.status, 201, JSON.stringify(ravi.body));
    assert.equal(ravi.body.items[0].productId, "p_test");

    const cfg = stores.get("TestModeConfig").get("GLOBAL");
    stores.get("TestModeConfig").set("GLOBAL", { ...cfg, enabled: false });
    invalidateTestMode();
    assert.equal((await ask([{ productId: "p_test", qty: 2 }], "usr_2")).status, 400);
  });

  test("product, category and custom lines mix in one request, in order", async () => {
    const res = await ask([{ productId: "p_book", qty: 20 }, { categoryId: "cat_pen", qty: 100 }, { customName: "Chart paper", qty: 40 }]);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.items.map((i) => [i.kind, i.name, i.qty]), [
      ["product", "Long Notebook 172pg", 20],
      ["category", "Pens", 100],
      ["custom", "Chart paper", 40],
    ]);
    assert.equal(res.body.items[1].brand, undefined); // other kinds keep their shape
    assert.equal(res.body.items[1].icon, "pen");
  });

  test("the same product twice is merged into one line (capped at the line maximum)", async () => {
    const res = await ask([{ productId: "p_pen", qty: 60 }, { customName: "Erasers", qty: 10 }, { productId: "p_pen", qty: 40 }]);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.items.map((i) => [i.kind, i.name, i.qty]), [
      ["product", "Gel Pen Blue", 100],
      ["custom", "Erasers", 10],
    ]);
    const capped = await ask([{ productId: "p_pen", qty: 100000 }, { productId: "p_pen", qty: 5 }]);
    assert.equal(capped.status, 201);
    assert.equal(capped.body.items.length, 1);
    assert.equal(capped.body.items[0].qty, 100000);
  });

  test("admin \"Generate new bill\" accepts product lines under the same rules", async () => {
    const res = await admin("POST", "/", {
      customer: { businessName: "New Co", email: "new@co.test" },
      items: [{ productId: "p_pen", qty: 25 }, { productId: "p_pen", qty: 5 }, { categoryId: "cat_nb", qty: 10 }],
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.deepEqual(res.body.data.items.map((i) => [i.kind, i.productId ?? i.categoryId, i.qty]), [
      ["product", "p_pen", 30],
      ["category", "cat_nb", 10],
    ]);
    assert.equal(res.body.data.items[0].brand, "Cello");

    const test = await admin("POST", "/", { customer: { userId: "usr_1" }, items: [{ productId: "p_test", qty: 1 }] });
    assert.equal(test.status, 400);
    assert.equal(test.body.error.code, "PRODUCT_NOT_FOUND");
    assert.equal(test.body.error.field, "items.0.productId");
    assert.equal((await admin("POST", "/", { customer: { userId: "usr_2" }, items: [{ productId: "p_test", qty: 1 }] })).status, 201);
  });
});

describe("customer: own-only access", () => {
  test("list, detail and invoice link are scoped to the signed-in user", async () => {
    const mine = (await createAsAsha()).body;
    await call("POST", "/v1/bulk-requests", { user: "usr_2", body: { businessName: "Ravi Traders", email: "r@t.test", items: [{ customName: "Files", qty: 3 }] } });

    const list = await call("GET", "/v1/bulk-requests", { user: "usr_1" });
    assert.equal(list.status, 200);
    assert.deepEqual(list.body.data.map((d) => d.id), [mine.id]);

    assert.equal((await call("GET", `/v1/bulk-requests/${mine.id}`, { user: "usr_1" })).status, 200);
    const other = await call("GET", `/v1/bulk-requests/${mine.id}`, { user: "usr_2" });
    assert.equal(other.status, 404);
    assert.equal(other.body.error.code, "NOT_FOUND");
    assert.equal((await call("GET", `/v1/bulk-requests/${mine.id}/invoice`, { user: "usr_2" })).status, 404);

    const noInvoice = await call("GET", `/v1/bulk-requests/${mine.id}/invoice`, { user: "usr_1" });
    assert.equal(noInvoice.status, 404);
    assert.equal(noInvoice.body.error.code, "NO_INVOICE");
  });

  test("the quote is hidden until the request is quoted, and only the customer subset is shown", async () => {
    const { body: r } = await createAsAsha();
    // A saved quote moves a new request to quoted; force it back to check the gate.
    await admin("PUT", `/${r.id}/quote`, { lines: [{ name: "Notebook", gstRate: 18, qty: 2, unitPrice: 50 }] });
    const row = stores.get("BulkInquiry").get(r.id);
    stores.get("BulkInquiry").set(r.id, { ...row, status: "in_review" });
    assert.equal((await call("GET", `/v1/bulk-requests/${r.id}`, { user: "usr_1" })).body.quote, null);

    stores.get("BulkInquiry").set(r.id, { ...row, status: "quoted" });
    const q = (await call("GET", `/v1/bulk-requests/${r.id}`, { user: "usr_1" })).body.quote;
    assert.deepEqual(Object.keys(q).sort(), ["delivery", "discount", "lines", "notes", "subtotal", "total", "validUntil"]);
    assert.deepEqual(q.lines, [{ name: "Notebook", qty: 2, unitPrice: 50, lineTotal: 100 }]);
  });
});

describe("legacy POST /v1/bulk-inquiries", () => {
  test("maps the old inquiry onto a bulk request", async () => {
    const res = await call("POST", "/v1/bulk-inquiries", {
      user: "usr_2",
      body: { name: "Ravi Shah", institution: "Ravi Traders", productsNeeded: "500 A4 registers and 200 pens", quantity: "700 pcs", phone: "+919811111111", email: "ravi@traders.test", notes: "urgent" },
    });
    assert.equal(res.status, 201);
    assert.equal(res.body.status, "received");
    const d = stores.get("BulkInquiry").get(res.body.id);
    assert.equal(d.businessName, "Ravi Traders");
    assert.equal(d.contactName, "Ravi Shah");
    assert.equal(d.userId, "usr_2");
    assert.match(d.requestNumber, /^BLK-\d{6}$/);
    assert.equal(d.items.length, 1);
    assert.equal(d.items[0].kind, "custom");
    assert.equal(d.items[0].customName, "500 A4 registers and 200 pens");
    assert.equal(d.items[0].qty, 700);
    assert.equal(d.notes, "urgent");
    assert.equal(d.productsNeeded, "500 A4 registers and 200 pens"); // legacy columns as sent
    assert.equal(d.quantity, "700 pcs");

    // institution missing → name; unparsable quantity → 1; long text trimmed to 120
    const anon = await call("POST", "/v1/bulk-inquiries", {
      body: { name: "Walk In", productsNeeded: "y".repeat(300), quantity: "lots", phone: "+919822222222" },
    });
    assert.equal(anon.status, 201);
    const a = stores.get("BulkInquiry").get(anon.body.id);
    assert.equal(a.businessName, "Walk In");
    assert.equal(a.userId, null);
    assert.equal(a.items[0].qty, 1);
    assert.equal(a.items[0].customName.length, 120);

    const mine = await call("GET", "/v1/bulk-inquiries/me", { user: "usr_2" });
    assert.deepEqual(Object.keys(mine.body.data[0]).sort(), ["createdAt", "id", "productsNeeded", "quantity", "requiredBy", "status"]);
    // It is a real bulk request in the new API too.
    assert.equal((await call("GET", `/v1/bulk-requests/${res.body.id}`, { user: "usr_2" })).status, 200);
  });
});

// ---------------------------------------------------------------------------
// Admin: quote
// ---------------------------------------------------------------------------

describe("admin: PUT /:id/quote", () => {
  test("recomputes totals and the GST contained in them — CGST+SGST in Gujarat", async () => {
    const { body: r } = await createAsAsha();
    await admin("PATCH", `/${r.id}`, { billing: { address: GUJARAT } });
    const res = await admin("PUT", `/${r.id}/quote`, {
      lines: [
        { name: "Long notebook", hsnCode: "4820", gstRate: 18, qty: 10, unitPrice: 118, lineTotal: 1 },
        { name: "Pens", gstRate: 12, qty: 5, unitPrice: 22.4 },
      ],
      delivery: 150,
      notes: "Delivered in 5 days",
      subtotal: 1,
      total: 1,
    });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const q = res.body.data.quote;
    assert.equal(q.lines[0].lineTotal, 1180);
    assert.equal(q.lines[1].lineTotal, 112);
    assert.equal(q.subtotal, 1292);
    assert.equal(q.delivery, 150);
    assert.equal(q.total, 1442);
    // 1180 incl. 18% → 1000 + 180; 112 incl. 12% → 100 + 12
    assert.equal(q.taxableValue, 1100);
    assert.deepEqual(q.tax, { cgst: 96, sgst: 96, igst: 0, total: 192 });
    assert.equal(res.body.data.status, "quoted");
    assert.equal(calls.push.at(-1).title, `Quote ready for ${r.requestNumber}`);
  });

  test("IGST outside the home state, discount apportioned before tax", async () => {
    const { body: r } = await createAsAsha();
    await admin("PATCH", `/${r.id}`, { billing: { address: { ...GUJARAT, state: "Maharashtra" } } });
    const q = (await admin("PUT", `/${r.id}/quote`, { lines: [{ name: "Notebook", gstRate: 18, qty: 10, unitPrice: 118 }], discount: 118 })).body.data.quote;
    assert.equal(q.total, 1062);
    assert.equal(q.taxableValue, 900);
    assert.deepEqual(q.tax, { cgst: 0, sgst: 0, igst: 162, total: 162 });

    // Changing the billing state re-splits the tax.
    const moved = (await admin("PATCH", `/${r.id}`, { billing: { address: { state: "Gujarat" } } })).body.data.quote;
    assert.deepEqual(moved.tax, { cgst: 81, sgst: 81, igst: 0, total: 162 });
  });

  test("discount above the subtotal is rejected", async () => {
    const { body: r } = await createAsAsha();
    const res = await admin("PUT", `/${r.id}/quote`, { lines: [{ name: "Notebook", qty: 1, unitPrice: 100 }], discount: 100.01 });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, "DISCOUNT_EXCEEDS_SUBTOTAL");
    assert.equal(stores.get("BulkInquiry").get(r.id).quote, null);
  });

  test("product lines default name / HSN / GST rate from the product, else the store rate", async () => {
    const { body: r } = await createAsAsha();
    const q = (
      await admin("PUT", `/${r.id}/quote`, {
        lines: [
          { productId: "p_reg", qty: 3, unitPrice: 100 },
          { productId: "p_nogst", qty: 1, unitPrice: 50 },
          { productId: "p_reg", name: "Custom name", hsnCode: "9608", gstRate: 5, qty: 1, unitPrice: 10 },
        ],
      })
    ).body.data.quote;
    assert.deepEqual(
      q.lines.map((l) => [l.productId, l.name, l.hsnCode, l.gstRate]),
      [
        ["p_reg", "A4 Register 200pg", "4820", 12],
        ["p_nogst", "Sketch pens set", null, 18],
        ["p_reg", "Custom name", "9608", 5],
      ],
    );
    const missing = await admin("PUT", `/${r.id}/quote`, { lines: [{ productId: "p_gone", qty: 1, unitPrice: 1 }] });
    assert.equal(missing.status, 400);
    assert.equal(missing.body.error.code, "PRODUCT_NOT_FOUND");
    const unnamed = await admin("PUT", `/${r.id}/quote`, { lines: [{ qty: 1, unitPrice: 1 }] });
    assert.equal(unnamed.status, 400);
  });
});

// ---------------------------------------------------------------------------
// Admin: invoice
// ---------------------------------------------------------------------------

describe("admin: invoice", () => {
  test("needs a quote and a billing state", async () => {
    const { body: r } = await createAsAsha();
    const noQuote = await admin("POST", `/${r.id}/invoice`);
    assert.equal(noQuote.status, 400);
    assert.equal(noQuote.body.error.code, "NO_QUOTE");
    await admin("PUT", `/${r.id}/quote`, { lines: [{ name: "Notebook", qty: 1, unitPrice: 100 }] });
    const noState = await admin("POST", `/${r.id}/invoice`);
    assert.equal(noState.status, 400);
    assert.equal(noState.body.error.code, "BILLING_STATE_REQUIRED");
    assert.equal((await admin("GET", `/${r.id}/invoice/pdf`)).body.error.code, "NO_INVOICE");
  });

  test("number from its own series, assigned once; regenerating bumps the revision", async () => {
    const fy = fyYearFor(new Date());
    const id = await quotedRequest();
    const first = await admin("POST", `/${id}/invoice`);
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.data.invoice.number, `CM/BLK/${fy}/000001`);
    assert.equal(first.body.data.invoice.revision, 1);
    assert.equal(first.body.data.invoice.total, 1180);
    assert.equal(first.body.data.status, "invoiced");
    assert.equal(calls.uploads.at(-1).key, `invoices/bulk/${fy}/${id}-r1.pdf`);

    await admin("PUT", `/${id}/quote`, { lines: [{ name: "Long notebook", gstRate: 18, qty: 20, unitPrice: 118 }] });
    const again = (await admin("POST", `/${id}/invoice`)).body.data;
    assert.equal(again.invoice.number, `CM/BLK/${fy}/000001`);
    assert.equal(again.invoice.revision, 2);
    assert.equal(again.invoice.total, 2360);

    const other = await quotedRequest();
    assert.equal((await admin("POST", `/${other}/invoice`)).body.data.invoice.number, `CM/BLK/${fy}/000002`);
    // The order invoice series is untouched.
    assert.equal(stores.get("Counter").has(`invoice:${fy}`), false);
  });

  test("HTML: TAX INVOICE, BULK ORDER, Bill To GSTIN, Place of Supply code; PDF is an attachment", async () => {
    const id = await quotedRequest();
    // Preview works as a draft before issue.
    const draft = await admin("GET", `/${id}/invoice/preview`);
    assert.equal(draft.status, 200);
    assert.match(draft.body.toString(), /DRAFT/);

    await admin("POST", `/${id}/invoice`);
    const res = await admin("GET", `/${id}/invoice/preview`);
    assert.match(res.headers.get("content-type"), /text\/html/);
    const html = res.body.toString();
    assert.match(html, /TAX INVOICE/);
    assert.match(html, /BULK ORDER/);
    assert.match(html, new RegExp(`GSTIN: ${BUYER_GSTIN}`));
    assert.match(html, /Place of Supply: Gujarat \(24\)/);
    assert.match(html, /CM\/BLK\//);
    assert.match(html, /Shree Vidyalaya/);
    assert.match(html, /CGST/);
    assert.match(html, /Rupees One Thousand One Hundred Eighty Only/);

    const pdf = await admin("GET", `/${id}/invoice/pdf`);
    assert.equal(pdf.status, 200);
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.match(pdf.headers.get("content-disposition"), /^attachment; filename="CM-BLK-.*\.pdf"$/);
    assert.equal(pdf.body.subarray(0, 4).toString(), "%PDF");
  });

  test("the customer gets a short-lived link once invoiced", async () => {
    const id = await quotedRequest();
    await admin("POST", `/${id}/invoice`);
    const res = await call("GET", `/v1/bulk-requests/${id}/invoice`, { user: "usr_1" });
    assert.equal(res.status, 200);
    assert.match(res.body.url, /\/v1\/bulk-requests\/invoice-link\//);
    const view = (await call("GET", `/v1/bulk-requests/${id}`, { user: "usr_1" })).body;
    assert.equal(view.invoice.total, 1180);
    assert.equal(view.status, "invoiced");
  });
});

// ---------------------------------------------------------------------------
// Admin: send + public link
// ---------------------------------------------------------------------------

describe("admin: POST /:id/send", () => {
  test("goes only to the request's own email and user; wa.me link has digits only", async () => {
    const id = await quotedRequest();
    await admin("PATCH", `/${id}`, { billing: { email: "accounts@vidyalaya.test", phone: "+91 98765-43210" } });
    assert.equal((await admin("POST", `/${id}/send`)).body.error.code, "NO_INVOICE");
    await admin("POST", `/${id}/invoice`);
    // A second, unrelated request must not receive anything.
    await call("POST", "/v1/bulk-requests", { user: "usr_2", body: { businessName: "Ravi Traders", email: "r@t.test", items: [{ customName: "Files", qty: 3 }] } });
    calls.push.length = 0;
    calls.mail.length = 0;

    const override = await admin("POST", `/${id}/send`, { to: "attacker@evil.test" });
    assert.equal(override.status, 400);
    assert.equal(calls.mail.length, 0);

    const res = await admin("POST", `/${id}/send`, {});
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const out = res.body.data;
    assert.deepEqual(out.email, { sent: true, to: "accounts@vidyalaya.test" });
    assert.deepEqual(out.push, { sent: true });
    assert.ok(out.sentAt);
    assert.equal(calls.mail.length, 1);
    assert.equal(calls.mail[0].to, "accounts@vidyalaya.test");
    assert.equal(calls.mail[0].attachments[0].contentType, "application/pdf");
    assert.equal(calls.mail[0].attachments[0].content.subarray(0, 4).toString(), "%PDF");
    assert.equal(calls.push.length, 1);
    assert.equal(calls.push[0].userId, "usr_1");
    assert.equal(calls.push[0].type, "bulk_request");

    const wa = new URL(out.whatsappUrl);
    assert.equal(wa.origin, "https://wa.me");
    assert.equal(wa.pathname, "/919876543210");
    const text = wa.searchParams.get("text");
    assert.match(text, /BLK-\d{6}/);
    assert.match(text, /₹1,180/);
    const link = text.match(/https?:\/\/\S+invoice-link\/\S+/)[0];
    assert.ok(calls.mail[0].text.includes(link));

    const d = stores.get("BulkInquiry").get(id);
    assert.deepEqual(d.invoice.sentVia.sort(), ["email", "push"]);
    assert.equal(d.events.at(-1).code, "invoice_sent");
    assert.ok(calls.audit.some((a) => a.action === "bulk_order.send"));

    // Push only / no phone → no WhatsApp link.
    await admin("PATCH", `/${id}`, { billing: { phone: null } });
    calls.mail.length = 0;
    const pushOnly = (await admin("POST", `/${id}/send`, { email: false })).body.data;
    assert.equal(calls.mail.length, 0);
    // No billing phone → the request's own phone; neither → no WhatsApp link.
    assert.equal(new URL(pushOnly.whatsappUrl).pathname, "/919876543210");
    assert.deepEqual(pushOnly.email, { sent: false, to: null });
    const row = stores.get("BulkInquiry").get(id);
    stores.get("BulkInquiry").set(id, { ...row, phone: null });
    assert.equal((await admin("POST", `/${id}/send`, { email: false })).body.data.whatsappUrl, null);
  });

  test("a request without an app user gets no push", async () => {
    const created = await admin("POST", "/", {
      customer: { businessName: "Walk-in School", email: "school@walkin.test", phone: "9812345678", address: GUJARAT },
      quote: { lines: [{ name: "Chalk boxes", qty: 10, unitPrice: 30 }] },
    });
    const id = created.body.data.id;
    await admin("POST", `/${id}/invoice`);
    calls.push.length = 0;
    const out = (await admin("POST", `/${id}/send`, {})).body.data;
    assert.deepEqual(out.push, { sent: false });
    assert.equal(calls.push.length, 0);
    assert.equal(calls.mail.at(-1).to, "school@walkin.test");
    assert.equal(new URL(out.whatsappUrl).pathname, "/919812345678");
  });
});

describe("public invoice link", () => {
  const tokenOf = (url) => url.split("/invoice-link/")[1];

  test("resolves only its own request and revision, and expires", async () => {
    const a = await quotedRequest();
    const b = await quotedRequest();
    await admin("POST", `/${a}/invoice`);
    await admin("POST", `/${b}/invoice`);
    const sentA = (await admin("POST", `/${a}/send`, { push: false })).body.data;
    const linkA = decodeURIComponent(sentA.whatsappUrl).match(/https?:\/\/\S+invoice-link\/\S+/)[0];

    const ok = await call("GET", `/v1/bulk-requests/invoice-link/${tokenOf(linkA)}`);
    assert.equal(ok.status, 200);
    assert.equal(ok.headers.get("content-type"), "application/pdf");
    assert.equal(ok.body.subarray(0, 4).toString(), "%PDF");

    // Tampering: put B's id in A's token payload, keep A's signature.
    const [, sig] = tokenOf(linkA).split(".");
    const payload = Buffer.from(tokenOf(linkA).split(".")[0], "base64url").toString().replace(a, b);
    const forged = `${Buffer.from(payload).toString("base64url")}.${sig}`;
    assert.equal((await call("GET", `/v1/bulk-requests/invoice-link/${forged}`)).status, 404);
    assert.equal((await call("GET", `/v1/bulk-requests/invoice-link/garbage`)).status, 404);

    // Expired.
    const old = signInvoiceToken(a, 1, { now: Date.now() - 31 * 24 * 3600 * 1000 });
    assert.equal((await call("GET", `/v1/bulk-requests/invoice-link/${old}`)).status, 404);
    // A valid token for B serves B (not A).
    assert.equal((await call("GET", `/v1/bulk-requests/invoice-link/${signInvoiceToken(b, 1)}`)).status, 200);

    // Regenerating A retires the revision-1 link.
    await admin("POST", `/${a}/invoice`);
    assert.equal((await call("GET", `/v1/bulk-requests/invoice-link/${tokenOf(linkA)}`)).status, 404);
    assert.equal((await call("GET", `/v1/bulk-requests/invoice-link/${signInvoiceToken(a, 2)}`)).status, 200);
  });
});

// ---------------------------------------------------------------------------
// Admin: payment, status, billing
// ---------------------------------------------------------------------------

describe("admin: payment record", () => {
  test("unpaid → partial → paid moves the request; overpayment rejected; withdrawing steps back", async () => {
    const id = await quotedRequest();
    await admin("POST", `/${id}/invoice`);

    const noAmount = await admin("POST", `/${id}/payment`, { status: "partial" });
    assert.equal(noAmount.status, 400);
    const over = await admin("POST", `/${id}/payment`, { status: "partial", amountPaid: 5000 });
    assert.equal(over.body.error.code, "AMOUNT_EXCEEDS_TOTAL");
    const bogus = await admin("POST", `/${id}/payment`, { status: "paid", method: "crypto" });
    assert.equal(bogus.status, 400);

    const partial = (await admin("POST", `/${id}/payment`, { status: "partial", amountPaid: 500, method: "upi", reference: "UTR123" })).body.data;
    assert.equal(partial.payment.status, "partial");
    assert.equal(partial.payment.amountPaid, 500);
    assert.equal(partial.status, "invoiced");
    const html = (await admin("GET", `/${id}/invoice/preview`)).body.toString();
    assert.match(html, /Partially paid/);
    assert.match(html, /Balance Due/);

    // "Paid" with less than the total is refused (it must be a part payment).
    const short = await admin("POST", `/${id}/payment`, { status: "paid", amountPaid: 500 });
    assert.equal(short.body.error.code, "PAID_BELOW_TOTAL");

    calls.push.length = 0;
    const paid = (await admin("POST", `/${id}/payment`, { status: "paid", method: "bank", reference: "NEFT9" })).body.data;
    assert.equal(paid.payment.status, "paid");
    assert.equal(paid.payment.amountPaid, 1180);
    assert.equal(paid.payment.method, "bank");
    assert.ok(paid.payment.paidAt);
    assert.equal(paid.status, "paid");
    assert.equal(calls.push[0].title, `Payment received for ${paid.requestNumber}`);
    assert.equal((await call("GET", `/v1/bulk-requests/${id}`, { user: "usr_1" })).body.payment.status, "paid");

    const undone = (await admin("POST", `/${id}/payment`, { status: "unpaid" })).body.data;
    assert.equal(undone.status, "invoiced");
    assert.equal(undone.payment.amountPaid, 0);
    assert.ok(calls.audit.filter((a) => a.action === "bulk_order.payment").length >= 3);
    assert.ok(undone.events.some((e) => e.code === "payment_recorded"));
  });
});

describe("admin: PATCH /:id", () => {
  test("GSTIN validated; billing audited before/after; status changes notify", async () => {
    const { body: r } = await createAsAsha();
    const bad = await admin("PATCH", `/${r.id}`, { billing: { gstin: "24ABCDE1234F1Z" } });
    assert.equal(bad.status, 400);

    calls.audit.length = 0;
    const ok = await admin("PATCH", `/${r.id}`, { billing: { gstin: "24abcde1234f1z5", address: GUJARAT } });
    assert.equal(ok.body.data.billing.gstin, BUYER_GSTIN);
    const audit = calls.audit.find((a) => a.action === "bulk_order.update");
    assert.equal(audit.before.billing.gstin, null);
    assert.equal(audit.after.billing.gstin, BUYER_GSTIN);

    assert.equal((await admin("PATCH", `/${r.id}`, { status: "quoted" })).body.error.code, "NO_QUOTE");
    const review = (await admin("PATCH", `/${r.id}`, { status: "contacted" })).body.data; // legacy value accepted
    assert.equal(review.status, "in_review");
    assert.equal(review.statusLabel, "In review");

    calls.push.length = 0;
    const cancelled = (await admin("PATCH", `/${r.id}`, { status: "cancelled", adminNote: "Customer withdrew" })).body.data;
    assert.equal(cancelled.status, "cancelled");
    assert.equal(cancelled.adminNote, "Customer withdrew");
    assert.equal(calls.push[0].title, `Bulk request ${r.requestNumber} cancelled`);
    assert.equal((await admin("PUT", `/${r.id}/quote`, { lines: [{ name: "x", qty: 1, unitPrice: 1 }] })).body.error.code, "REQUEST_CANCELLED");
  });

  test("a cancelled request can't be sent and the customer no longer sees its quote or invoice", async () => {
    const id = await quotedRequest();
    await admin("POST", `/${id}/invoice`);
    assert.ok((await call("GET", `/v1/bulk-requests/${id}`, { user: "usr_1" })).body.invoice);
    await admin("PATCH", `/${id}`, { status: "cancelled" });

    calls.push.length = 0;
    const sent = await admin("POST", `/${id}/send`, { email: false });
    assert.equal(sent.body.error.code, "REQUEST_CANCELLED");
    assert.equal(calls.push.length, 0);

    const view = (await call("GET", `/v1/bulk-requests/${id}`, { user: "usr_1" })).body;
    assert.equal(view.status, "cancelled");
    assert.equal(view.quote, null);
    assert.equal(view.invoice, null);
    assert.equal((await call("GET", `/v1/bulk-requests/${id}/invoice`, { user: "usr_1" })).status, 404);
    // The admin still sees everything, and new-format requests carry no legacy box.
    const adminView = (await admin("GET", `/${id}`)).body.data;
    assert.ok(adminView.invoice);
    assert.equal(adminView.legacy, null);
  });
});

// ---------------------------------------------------------------------------
// Admin: create, counts, customers
// ---------------------------------------------------------------------------

describe("admin: POST / (generate new bill)", () => {
  test("with a userId copies that user's contact and latest bulk billing", async () => {
    const { body: prev } = await createAsAsha();
    await admin("PATCH", `/${prev.id}`, { billing: { gstin: BUYER_GSTIN, address: GUJARAT } });

    const res = await admin("POST", "/", {
      customer: { userId: "usr_1" },
      quote: { lines: [{ name: "Registers", gstRate: 12, qty: 100, unitPrice: 56 }], delivery: 200 },
    });
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const d = res.body.data;
    assert.match(d.requestNumber, /^BLK-\d{6}$/);
    assert.equal(d.source, "admin");
    assert.equal(d.userId, "usr_1");
    assert.equal(d.contactName, "Asha Patel");
    assert.equal(d.email, "asha@example.test");
    assert.equal(d.phone, "+919800000001");
    assert.deepEqual(d.customer, { name: "Asha Patel", email: "asha@example.test", phone: "+919800000001" });
    assert.equal(d.billing.businessName, "Shree Vidyalaya");
    assert.equal(d.billing.gstin, BUYER_GSTIN);
    assert.equal(d.billing.address.city, "Godhra");
    assert.equal(d.billing.email, "asha@example.test");
    assert.equal(d.status, "quoted");
    assert.equal(d.quote.total, 5800);
    assert.deepEqual(d.quote.tax, { cgst: 300, sgst: 300, igst: 0, total: 600 });
    // The customer can see it in the app, with the quoted lines as its items
    // (an admin-made bill has no requested items); the admin still sees none.
    const seen = (await call("GET", `/v1/bulk-requests/${d.id}`, { user: "usr_1" })).body;
    assert.equal(seen.quote.total, 5800);
    assert.deepEqual(seen.items.map((i) => [i.name, i.qty]), [["Registers", 100]]);
    assert.deepEqual(d.items, []);

    assert.equal((await admin("POST", "/", { customer: { userId: "usr_missing" } })).status, 404);
    assert.equal((await admin("POST", "/", { customer: { businessName: "No Email Co" } })).status, 400);
    const plainNew = (await admin("POST", "/", { customer: { businessName: "New Co", email: "new@co.test" }, items: [{ customName: "Pens", qty: 10 }] })).body.data;
    assert.equal(plainNew.status, "received");
    assert.equal(plainNew.userId, null);
    assert.equal(plainNew.items[0].name, "Pens");
  });
});

describe("admin: list, counts, customers", () => {
  test("counts fold legacy statuses; search and customer filters", async () => {
    const a = (await createAsAsha()).body;
    await call("POST", "/v1/bulk-requests", { user: "usr_2", body: { businessName: "Ravi Traders", email: "ravi@example.test", items: [{ customName: "Files", qty: 3 }] } });
    stores.get("BulkInquiry").set("bi_legacy", {
      _id: "bi_legacy", name: "Old School", productsNeeded: "chalk", quantity: "20", phone: "+919800000009", status: "contacted",
      createdAt: new Date(Date.now() - 1e9), updatedAt: new Date(), events: [], items: [],
    });
    stores.get("BulkInquiry").set("bi_closed", {
      _id: "bi_closed", name: "Older School", productsNeeded: "dusters", phone: "+919800000010", status: "closed",
      createdAt: new Date(Date.now() - 2e9), updatedAt: new Date(), events: [], items: [],
    });

    const counts = (await admin("GET", "/counts")).body.data;
    assert.deepEqual(counts, { received: 2, in_review: 1, quoted: 0, invoiced: 0, paid: 0, completed: 1, cancelled: 0, all: 4 });
    assert.deepEqual((await admin("GET", "/new-count")).body.data, { count: 2 });

    const inReview = (await admin("GET", "/?status=in_review")).body;
    assert.deepEqual(inReview.data.map((d) => d.id), ["bi_legacy"]);
    assert.equal(inReview.data[0].status, "in_review");
    assert.equal(inReview.data[0].legacy.productsNeeded, "chalk");
    assert.equal(inReview.data[0].items[0].name, "chalk");

    const search = (await admin("GET", `/?search=${a.requestNumber}`)).body;
    assert.deepEqual(search.data.map((d) => d.id), [a.id]);
    assert.equal(search.meta.total, 1);
    assert.equal((await admin("GET", "/?search=vidyalaya")).body.data.length, 1);
    assert.equal((await admin("GET", "/?customer=usr_2")).body.data[0].businessName, "Ravi Traders");
    assert.equal((await admin("GET", "/?customer=OFFICE@vidyalaya.test")).body.data[0].id, a.id);

    // Legacy document detail gets a request number the first time it is edited.
    const legacy = (await admin("PATCH", "/bi_legacy", { adminNote: "called" })).body.data;
    assert.match(legacy.requestNumber, /^BLK-\d{6}$/);
  });

  test("customers merge app users with past billing contacts", async () => {
    const { body: r } = await createAsAsha();
    await admin("PATCH", `/${r.id}`, { billing: { gstin: BUYER_GSTIN, email: "asha@example.test" } });
    await admin("POST", "/", { customer: { businessName: "Walk-in School", email: "school@walkin.test", gstin: "24AAAAA0000A1Z5" } });

    const asha = (await admin("GET", "/customers?search=asha")).body.data;
    assert.equal(asha.length, 1);
    assert.equal(asha[0].userId, "usr_1");
    assert.equal(asha[0].name, "Asha Patel");
    assert.equal(asha[0].businessName, "Shree Vidyalaya");
    assert.equal(asha[0].gstin, BUYER_GSTIN);
    assert.equal(asha[0].requestCount, 1);
    assert.ok(asha[0].lastRequestAt);

    const walkin = (await admin("GET", "/customers?search=walk-in")).body.data;
    assert.equal(walkin.length, 1);
    assert.equal(walkin[0].userId, null);
    assert.equal(walkin[0].email, "school@walkin.test");
    assert.equal(walkin[0].gstin, "24AAAAA0000A1Z5");

    const ravi = (await admin("GET", "/customers?search=ravi")).body.data;
    assert.deepEqual(ravi.map((c) => [c.userId, c.requestCount]), [["usr_2", 0]]);
  });
});

describe("bulk requests never touch stock", () => {
  test("a full create → quote → invoice → send → paid flow writes no product", async () => {
    const before = structuredClone([...stores.get("Product").values()]);
    const id = await quotedRequest();
    await admin("PUT", `/${id}/quote`, { lines: [{ productId: "p_reg", qty: 35, unitPrice: 100 }, { productId: "p_nogst", qty: 7, unitPrice: 40 }] });
    await admin("POST", `/${id}/invoice`);
    await admin("POST", `/${id}/send`, {});
    await admin("POST", `/${id}/payment`, { status: "paid" });
    await admin("PATCH", `/${id}`, { status: "completed" });
    assert.equal(productWrites.length, 0);
    assert.deepEqual([...stores.get("Product").values()], before);
    assert.equal(stores.has("Order"), false);
  });
});
