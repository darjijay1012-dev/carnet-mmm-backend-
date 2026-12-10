import { test, describe, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Categories, subcategories, products and image uploads, driven over HTTP
 * exactly the way the admin panel calls them: real routers, real admin JWT
 * auth and permission checks, real Zod validation and services, real admin
 * error envelope. Mongoose models keep their schemas and validation; only
 * their query statics are served from an in-memory store, and S3 is a fake.
 *
 * Regression cover for "everything is filled in but saving says Required":
 * the create schemas demanded a `slug` the admin form never sends.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "..", "..");

Object.assign(process.env, {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  MONGO_URI: "mongodb://127.0.0.1:1/never-connected",
  CRON_ENABLED: "false",
  JWT_SECRET: "catalog-routes-test-secret-0123456789",
});

const exportNames = (rel) =>
  [...readFileSync(path.join(src, rel), "utf8").matchAll(/^export (?:async )?(?:const|function|let|class) (\w+)/gm)].map(
    (m) => m[1],
  );
const mockModule = (rel, overrides = {}) => {
  const named = Object.fromEntries(exportNames(rel).map((n) => [n, async () => null]));
  Object.assign(named, overrides);
  mock.module(pathToFileURL(path.join(src, rel)).href, { namedExports: named, defaultExport: named });
};

const s3 = { uploads: [], failNext: null };
mockModule("modules/admin/models/auditLog.model.js", { writeAudit: async () => null });
mockModule("services/s3.service.js", {
  isStorageConfigured: () => true,
  publicUrlFor: (key) => `https://cdn.test/${key}`,
  uploadBuffer: async ({ key, body, contentType }) => {
    if (s3.failNext) {
      const e = new Error("denied");
      e.name = s3.failNext;
      s3.failNext = null;
      throw e;
    }
    s3.uploads.push({ key, bytes: body.length, contentType });
    return { key, url: `https://cdn.test/${key}` };
  },
  presignPut: async ({ key }) => ({ uploadUrl: `https://s3.test/${key}?sig=1`, publicUrl: `https://cdn.test/${key}` }),
  deleteObject: async () => null,
});

const { default: express } = await import("express");
const { default: Category } = await import("../category/category.model.js");
const { default: Product } = await import("../product/product.model.js");
const { default: AdminUser } = await import("./models/adminUser.model.js");
const { signAccessToken } = await import("../../utils/jwt.js");
const { default: categoriesRoutes } = await import("./categories/categories.routes.js");
const { default: productsRoutes } = await import("./products/products.routes.js");
const { default: uploadsRoutes } = await import("./uploads/uploads.routes.js");
const { default: adminErrorHandler } = await import("./admin.error.js");
const { default: errorHandler } = await import("../../middlewares/error.middleware.js");

// ---------------------------------------------------------------------------
// In-memory store behind the models (real schemas + validation)
// ---------------------------------------------------------------------------

const getPath = (obj, p) => p.split(".").reduce((v, k) => (v == null ? undefined : v[k]), obj);
const same = (a, b) => (a ?? null) === (b ?? null) || String(a) === String(b);
const matchValue = (actual, cond) => {
  if (cond instanceof RegExp) return typeof actual === "string" && cond.test(actual);
  if (cond && typeof cond === "object" && Object.keys(cond).some((k) => k.startsWith("$"))) {
    return Object.entries(cond).every(([op, v]) => {
      switch (op) {
        case "$in": return v.some((x) => same(actual, x));
        case "$ne": return !same(actual, v);
        case "$lte": return actual <= v;
        case "$gt": return actual > v;
        default: throw new Error(`fake store: unsupported operator ${op}`);
      }
    });
  }
  return same(actual, cond);
};
const matches = (obj, filter = {}) =>
  Object.entries(filter).every(([k, cond]) =>
    k === "$or" ? cond.some((f) => matches(obj, f)) : k === "$expr" ? true : matchValue(getPath(obj, k), cond),
  );

class FakeQuery {
  constructor(run) { this.run = run; }
  sort() { return this; }
  skip() { return this; }
  limit() { return this; }
  select() { return this; }
  lean() { this.isLean = true; return this; }
  then(ok, fail) { return Promise.resolve(this.run(this)).then(ok, fail); }
}

const installStore = (Model) => {
  const rows = new Map();
  const snap = (doc) => structuredClone(doc.toObject({ depopulate: true, virtuals: false, transform: false }));
  const out = (obj, q) => (obj == null ? null : q?.isLean ? structuredClone(obj) : Model.hydrate(structuredClone(obj)));
  const all = () => [...rows.values()];
  const uniquePaths = Object.entries(Model.schema.paths)
    .filter(([, p]) => p.options?.unique)
    .map(([name]) => name);

  Model.prototype.save = async function save() {
    await this.validate();
    for (const p of uniquePaths) {
      const clash = all().find((r) => r._id !== this._id && r[p] != null && r[p] === this.get(p));
      if (clash) throw Object.assign(new Error("E11000 duplicate key"), { code: 11000, keyValue: { [p]: this.get(p) } });
    }
    if (Model.schema.path("createdAt")) {
      this.createdAt ??= new Date();
      this.updatedAt = new Date();
    }
    rows.set(String(this._id), snap(this));
    return this;
  };
  Model.prototype.deleteOne = async function deleteOne() {
    rows.delete(String(this._id));
    return { deletedCount: 1 };
  };
  Model.find = (filter) => new FakeQuery((q) => all().filter((r) => matches(r, filter)).map((r) => out(r, q)));
  Model.findOne = (filter) => new FakeQuery((q) => out(all().find((r) => matches(r, filter)), q));
  Model.findById = (id) => new FakeQuery((q) => out(rows.get(String(id)), q));
  Model.exists = async (filter) => (all().find((r) => matches(r, filter)) ? { _id: "x" } : null);
  Model.countDocuments = async (filter = {}) => all().filter((r) => matches(r, filter)).length;
  Model.create = async (input) => new Model(input).save();
  Model.updateOne = async (filter, update) => {
    const hit = all().find((r) => matches(r, filter));
    if (hit) Object.assign(hit, update.$set ?? {});
    return { matchedCount: hit ? 1 : 0 };
  };
  Model.aggregate = async () => [];
  return rows;
};

const categories = installStore(Category);
const products = installStore(Product);
installStore(AdminUser);

// ---------------------------------------------------------------------------
// App + HTTP helpers
// ---------------------------------------------------------------------------

const app = express();
app.use(express.json({ limit: "1mb" }));
app.use("/v1/admin/categories", categoriesRoutes, adminErrorHandler);
app.use("/v1/admin/products", productsRoutes, adminErrorHandler);
app.use("/v1/admin/uploads", uploadsRoutes, adminErrorHandler);
app.use(errorHandler);

let server;
let base;
const tokens = {};

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}/v1/admin`;
  const admins = [
    { _id: "AU_super", name: "Owner", email: "owner@test.local", passwordHash: "x", role: "Super Admin" },
    { _id: "AU_support", name: "Help", email: "help@test.local", passwordHash: "x", role: "Support" },
  ];
  for (const a of admins) {
    await AdminUser.create(a);
    tokens[a.role] = (await signAccessToken(a._id, { kind: "admin" })).token;
  }
});
after(() => server?.close());

const call = async (method, url, body, { role = "Super Admin", headers = {} } = {}) => {
  const isForm = body instanceof FormData;
  const res = await fetch(`${base}${url}`, {
    method,
    headers: {
      ...(tokens[role] ? { authorization: `Bearer ${tokens[role]}` } : {}),
      ...(body && !isForm ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

describe("categories", () => {
  test("Add Category with just a name works (slug derived, appended last)", async () => {
    const first = await call("POST", "/categories", { name: "School Stationery", active: true });
    assert.equal(first.status, 201, JSON.stringify(first.body));
    assert.equal(first.body.data.slug, "school-stationery");
    const second = await call("POST", "/categories", { name: "Art & Craft" });
    assert.equal(second.status, 201);
    assert.equal(second.body.data.slug, "art-and-craft");
    assert.ok(second.body.data.sortOrder > first.body.data.sortOrder, "new category goes to the end");
  });

  test("a duplicate name is refused with a message that says so", async () => {
    const dup = await call("POST", "/categories", { name: "school stationery" });
    assert.equal(dup.status, 409);
    assert.match(dup.body.error.message, /already exists/);
    assert.equal(dup.body.error.field, "name");
  });

  test("a blank name says which field is missing, not a bare 'Required'", async () => {
    const res = await call("POST", "/categories", { name: "   " });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.field, "name");
    assert.equal(res.body.error.message, "Name is required");
    const missing = await call("POST", "/categories", {});
    assert.equal(missing.body.error.message, "Name is required");
  });

  test("a typed slug is normalised; a taken one is a 409 on the slug field", async () => {
    const res = await call("POST", "/categories", { name: "Office", slug: "Office Supplies!" });
    assert.equal(res.status, 201);
    assert.equal(res.body.data.slug, "office-supplies");
    const clash = await call("POST", "/categories", { name: "Office 2", slug: "office-supplies" });
    assert.equal(clash.status, 409);
    assert.equal(clash.body.error.field, "slug");
  });

  test("edit renames and toggles without touching the slug", async () => {
    const cat = [...categories.values()].find((c) => c.name === "Office");
    const res = await call("PATCH", `/categories/${cat._id}`, { name: "Office Essentials", active: false });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.name, "Office Essentials");
    assert.equal(res.body.data.active, false);
    assert.equal(res.body.data.slug, "office-supplies");
  });

  test("reorder accepts the admin's { ids } as well as { order }", async () => {
    const ids = [...categories.keys()].reverse();
    const viaIds = await call("PATCH", "/categories/reorder", { ids });
    assert.equal(viaIds.status, 200, JSON.stringify(viaIds.body));
    assert.equal(categories.get(ids[0]).sortOrder, 0);
    const viaOrder = await call("PATCH", "/categories/reorder", { order: [...ids].reverse() });
    assert.equal(viaOrder.status, 200);
    assert.equal(categories.get(ids[0]).sortOrder, ids.length - 1);
    const empty = await call("PATCH", "/categories/reorder", {});
    assert.equal(empty.status, 400);
  });

  test("subcategories: add with a name only, rename, toggle, refuse duplicates, delete", async () => {
    const parent = [...categories.values()].find((c) => c.slug === "school-stationery");
    const add = await call("POST", `/categories/${parent._id}/subcategories`, { name: "Notebooks" });
    assert.equal(add.status, 201, JSON.stringify(add.body));
    const sub = add.body.data.subcategories.find((s) => s.name === "Notebooks");
    assert.equal(sub.slug, "notebooks");

    const dup = await call("POST", `/categories/${parent._id}/subcategories`, { name: "NOTEBOOKS" });
    assert.equal(dup.status, 409);

    const rename = await call("PATCH", `/categories/${parent._id}/subcategories/${sub.id}`, { name: "Notebooks & Diaries" });
    assert.equal(rename.status, 200);
    const toggled = await call("PATCH", `/categories/${parent._id}/subcategories/${sub.id}/toggle`, { active: false });
    assert.equal(toggled.body.data.subcategories.find((s) => s.id === sub.id).active, false);

    const extra = await call("POST", `/categories/${parent._id}/subcategories`, { name: "Pens" });
    const pens = extra.body.data.subcategories.find((s) => s.name === "Pens");
    const del = await call("DELETE", `/categories/${parent._id}/subcategories/${pens.id}`);
    assert.equal(del.status, 200);
    assert.equal(categories.get(parent._id).subcategories.some((s) => s._id === pens.id), false);

    const missingParent = await call("POST", "/categories/cat_nope/subcategories", { name: "X" });
    assert.equal(missingParent.status, 404);
  });

  test("a role without categories:write gets 403, and no token gets 401", async () => {
    const res = await call("POST", "/categories", { name: "Nope" }, { role: "Support" });
    assert.equal(res.status, 403);
    const anon = await call("POST", "/categories", { name: "Nope" }, { role: "nobody" });
    assert.equal(anon.status, 401);
  });
});

// ---------------------------------------------------------------------------
// Products
// ---------------------------------------------------------------------------

describe("products", () => {
  let parent;
  let notebooks;

  before(() => {
    parent = [...categories.values()].find((c) => c.slug === "school-stationery");
    notebooks = parent.subcategories.find((s) => s.slug === "notebooks");
  });

  const draft = (over = {}) => ({
    name: "Classmate Spiral Notebook A5",
    brand: "Classmate",
    category: parent._id,
    subcategory: notebooks._id,
    mrp: 120,
    salePrice: 99,
    stock: 40,
    lowStockThreshold: 5,
    weightKg: null,
    gstRate: 12,
    hsnCode: "4820",
    status: "Active",
    featured: false,
    bestSeller: false,
    newArrival: true,
    images: ["https://cdn.test/product-image/a.jpg"],
    imageUrl: "https://cdn.test/product-image/a.jpg",
    ...over,
  });

  test("the Add Product form as the admin sends it (no slug) creates the product", async () => {
    const res = await call("POST", "/products", draft());
    assert.equal(res.status, 201, JSON.stringify(res.body));
    const p = res.body.data;
    assert.equal(p.slug, "classmate-spiral-notebook-a5");
    assert.equal(p.category, "School Stationery");
    assert.equal(p.categoryId, parent._id);
    assert.equal(p.subcategoryId, notebooks._id);
    assert.equal(p.imageUrl, "https://cdn.test/product-image/a.jpg");
    assert.equal(p.status, "Active");
  });

  test("the same name again gets the next free slug instead of failing", async () => {
    const res = await call("POST", "/products", draft({ sku: "", description: "" }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.slug, "classmate-spiral-notebook-a5-2");
  });

  test("category and subcategory can be given by name too", async () => {
    const res = await call("POST", "/products", draft({ name: "Doms Pencil", category: "School Stationery", subcategory: "Notebooks & Diaries" }));
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.equal(res.body.data.subcategoryId, notebooks._id);
  });

  test("missing required fields name the field", async () => {
    const res = await call("POST", "/products", { name: "Only a name" });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.field, "brand");
    assert.equal(res.body.error.message, "Brand is required");
    assert.ok(res.body.error.fields.mrp, "every failing field is listed");
  });

  test("unknown category, wrong subcategory and price above MRP are explained", async () => {
    const cat = await call("POST", "/products", draft({ category: "Nope" }));
    assert.equal(cat.status, 400);
    assert.equal(cat.body.error.field, "category");
    const sub = await call("POST", "/products", draft({ subcategory: "Pens" }));
    assert.equal(sub.status, 400);
    assert.equal(sub.body.error.field, "subcategory");
    const price = await call("POST", "/products", draft({ salePrice: 150 }));
    assert.equal(price.status, 400);
    assert.equal(price.body.error.message, "Sale price can't be more than the MRP");
  });

  test("edit: clearing the description, subcategory and every image really clears them", async () => {
    const created = await call("POST", "/products", draft({ name: "Clear Me", description: "Old text" }));
    const id = created.body.data.id;
    const res = await call("PATCH", `/products/${id}`, { description: "", subcategory: null, images: [] });
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.description, "");
    assert.equal(res.body.data.subcategoryId, null);
    assert.deepEqual(res.body.data.images, []);
    assert.equal(res.body.data.imageUrl, null, "thumbnail follows the images");
  });

  test("edit: a sale price above the stored MRP is refused", async () => {
    const id = [...products.values()][0]._id;
    const res = await call("PATCH", `/products/${id}`, { salePrice: 500 });
    assert.equal(res.status, 400);
    assert.equal(res.body.error.field, "salePrice");
  });

  test("edit: the status toggle on the list page sends only { status }", async () => {
    const id = [...products.values()][0]._id;
    const res = await call("PATCH", `/products/${id}`, { status: "Draft" });
    assert.equal(res.status, 200);
    assert.equal(res.body.data.status, "Draft");
    assert.equal(res.body.data.name, "Classmate Spiral Notebook A5", "nothing else changes");
  });

  test("edit: a slug already used by another product is a 409 on slug", async () => {
    const [a, b] = [...products.values()];
    const res = await call("PATCH", `/products/${b._id}`, { slug: a.slug });
    assert.equal(res.status, 409);
    assert.equal(res.body.error.field, "slug");
  });

  test("duplicate and delete still work", async () => {
    const id = [...products.values()][0]._id;
    const dup = await call("POST", `/products/${id}/duplicate`);
    assert.equal(dup.status, 201);
    assert.equal(dup.body.data.status, "Draft");
    const del = await call("DELETE", `/products/${dup.body.data.id}`);
    assert.equal(del.status, 200);
  });

  test("CSV import: quoted commas, subcategory in the category column, row errors", async () => {
    const csv = [
      "name,brand,sku,slug,category,mrp,salePrice,stock,lowStockThreshold",
      '"Notebook, Ruled A4",Classmate,CM-A4,,Notebooks & Diaries,120,85,50,5',
      "Bad Price,Classmate,,,School Stationery,abc,85,1,1",
      "Ghost,Classmate,,,Nowhere,10,5,1,1",
    ].join("\r\n");
    const form = new FormData();
    form.append("file", new Blob([csv], { type: "text/csv" }), "products.csv");
    const res = await call("POST", "/products/import", form);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.imported, 1);
    assert.equal(res.body.data.failed, 2);
    assert.deepEqual(res.body.data.errors.map((e) => e.row), [3, 4]);
    const made = [...products.values()].find((p) => p.name === "Notebook, Ruled A4");
    assert.equal(made.subcategoryId, notebooks._id);
  });
});

// ---------------------------------------------------------------------------
// Uploads (the product image path now goes through POST /admin/uploads)
// ---------------------------------------------------------------------------

describe("uploads", () => {
  const png = () => new Blob([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(64)], { type: "image/png" });

  test("a product image uploads through the server and returns its public URL", async () => {
    const form = new FormData();
    form.append("file", png(), "photo.png");
    form.append("purpose", "product-image");
    const res = await call("POST", "/uploads", form);
    assert.equal(res.status, 201, JSON.stringify(res.body));
    assert.match(res.body.data.url, /^https:\/\/cdn\.test\/product-image\/[0-9a-f]+\.png$/);
    assert.equal(s3.uploads.at(-1).contentType, "image/png");
  });

  test("a file over 5 MB is a 413 with a readable message, not a 500", async () => {
    const form = new FormData();
    form.append("file", new Blob([Buffer.alloc(5 * 1024 * 1024 + 10)], { type: "image/jpeg" }), "big.jpg");
    form.append("purpose", "product-image");
    const res = await call("POST", "/uploads", form);
    assert.equal(res.status, 413);
    assert.match(res.body.error.message, /5 MB/);
  });

  test("a non-image type is refused", async () => {
    const form = new FormData();
    form.append("file", new Blob(["GIF89a"], { type: "image/gif" }), "a.gif");
    const res = await call("POST", "/uploads", form);
    assert.equal(res.status, 400);
    assert.equal(res.body.error.code, "UNSUPPORTED_MEDIA_TYPE");
  });

  test("a storage failure names the likely cause", async () => {
    s3.failNext = "AccessDenied";
    const form = new FormData();
    form.append("file", png(), "photo.png");
    form.append("purpose", "product-image");
    const res = await call("POST", "/uploads", form);
    assert.equal(res.status, 502);
    assert.equal(res.body.error.code, "STORAGE_ERROR");
    assert.match(res.body.error.message, /isn't allowed to write/);
  });

  test("an oversized JSON body is a 413, not a 500", async () => {
    const res = await call("POST", "/products", { name: "x".repeat(1024 * 1024 + 1) });
    assert.equal(res.status, 413);
  });

  test("a Support admin (no catalogue write permission) can't upload", async () => {
    const form = new FormData();
    form.append("file", png(), "photo.png");
    const res = await call("POST", "/uploads", form, { role: "Support" });
    assert.equal(res.status, 403);
  });
});
