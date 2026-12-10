import { test, describe, before, after, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Product CSV import / export over HTTP, the way the admin's import window
 * calls it: real router, admin JWT + permissions, Zod, services and error
 * envelope. Mongo is an in-memory store behind the real models; S3 and the
 * image downloader are fakes (no network).
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "..", "..");

Object.assign(process.env, {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  MONGO_URI: "mongodb://127.0.0.1:1/never-connected",
  CRON_ENABLED: "false",
  JWT_SECRET: "products-csv-test-secret-0123456789",
});

const exportNames = (rel) =>
  [...readFileSync(path.join(src, rel), "utf8").matchAll(/^export (?:async )?(?:const|function|let|class) (\w+)/gm)].map(
    (m) => m[1],
  );
const moduleUrl = (rel) => pathToFileURL(path.join(src, rel)).href;
const mockModule = (rel, overrides = {}) => {
  const named = Object.fromEntries(exportNames(rel).map((n) => [n, async () => null]));
  Object.assign(named, overrides);
  mock.module(moduleUrl(rel), { namedExports: named, defaultExport: named });
};

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(32)]);
const s3 = { uploads: [] };
mockModule("modules/admin/models/auditLog.model.js", { writeAudit: async () => null });
mockModule("services/s3.service.js", {
  isStorageConfigured: () => true,
  publicUrlFor: (key) => `https://cdn.test/${key}`,
  uploadBuffer: async ({ key, body, contentType }) => {
    s3.uploads.push({ key, bytes: body.length, contentType });
    return { key, url: `https://cdn.test/${key}` };
  },
  presignPut: async () => null,
  deleteObject: async () => null,
});

// The real link helpers, a fake download: no network in tests.
const realRemote = await import(`${moduleUrl("services/remoteImage.service.js")}?real`);
const downloads = { calls: [], failing: new Map() };
mockModule("services/remoteImage.service.js", {
  ...realRemote,
  fetchRemoteImage: async (link) => {
    downloads.calls.push(link);
    const why = downloads.failing.get(link);
    if (why) throw new realRemote.ImageFetchError(why);
    return { buffer: PNG, mime: "image/png", ext: "png", url: link };
  },
});

const { default: express } = await import("express");
const { default: Category } = await import("../category/category.model.js");
const { default: Product } = await import("../product/product.model.js");
const { default: AdminUser } = await import("./models/adminUser.model.js");
const { default: ImportedImage } = await import("./models/importedImage.model.js");
const { signAccessToken } = await import("../../utils/jwt.js");
const { default: productsRoutes } = await import("./products/products.routes.js");
const { default: adminErrorHandler } = await import("./admin.error.js");
const { default: errorHandler } = await import("../../middlewares/error.middleware.js");

// ── in-memory store behind the real models ──────────────────────────────────

const getPath = (obj, p) => p.split(".").reduce((v, k) => (v == null ? undefined : v[k]), obj);
const same = (a, b) => (a ?? null) === (b ?? null) || String(a) === String(b);
const matchValue = (actual, cond) => {
  if (cond instanceof RegExp) return typeof actual === "string" && cond.test(actual);
  if (cond && typeof cond === "object" && !Array.isArray(cond) && Object.keys(cond).some((k) => k.startsWith("$"))) {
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
  sort(spec) { this.sortSpec = spec; return this; }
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
  const uniquePaths = Object.entries(Model.schema.paths).filter(([, p]) => p.options?.unique).map(([n]) => n);
  Model.prototype.save = async function save() {
    await this.validate();
    for (const p of uniquePaths) {
      const clash = all().find((r) => r._id !== this._id && r[p] != null && r[p] === this.get(p));
      if (clash) throw Object.assign(new Error("E11000 duplicate key"), { code: 11000, keyValue: { [p]: this.get(p) } });
    }
    rows.set(String(this._id), snap(this));
    return this;
  };
  Model.prototype.deleteOne = async function deleteOne() {
    rows.delete(String(this._id));
    return { deletedCount: 1 };
  };
  const list = (filter, q) => {
    const found = all().filter((r) => matches(r, filter));
    const [[key, dir] = []] = Object.entries(q.sortSpec ?? {});
    if (key) found.sort((a, b) => String(getPath(a, key)).localeCompare(String(getPath(b, key))) * (dir === -1 ? -1 : 1));
    return found.map((r) => out(r, q));
  };
  Model.find = (filter) => new FakeQuery((q) => list(filter, q));
  Model.findOne = (filter) => new FakeQuery((q) => out(all().find((r) => matches(r, filter)), q));
  Model.findById = (id) => new FakeQuery((q) => out(rows.get(String(id)), q));
  Model.exists = async (filter) => (all().find((r) => matches(r, filter)) ? { _id: "x" } : null);
  Model.countDocuments = async (filter = {}) => all().filter((r) => matches(r, filter)).length;
  Model.create = async (input) => new Model(input).save();
  return rows;
};

const categories = installStore(Category);
const products = installStore(Product);
const importedImages = installStore(ImportedImage);
installStore(AdminUser);

// ── app ─────────────────────────────────────────────────────────────────────

const app = express();
app.use(express.json());
app.use("/v1/admin/products", productsRoutes, adminErrorHandler);
app.use(errorHandler);

let server;
let base;
const tokens = {};

before(async () => {
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", resolve);
  });
  base = `http://127.0.0.1:${server.address().port}/v1/admin/products`;
  for (const a of [
    { _id: "AU_owner", name: "Owner", email: "owner@test.local", passwordHash: "x", role: "Super Admin" },
    { _id: "AU_support", name: "Help", email: "help@test.local", passwordHash: "x", role: "Support" },
  ]) {
    await AdminUser.create(a);
    tokens[a.role] = (await signAccessToken(a._id, { kind: "admin" })).token;
  }
  await Category.create({
    name: "School Stationery",
    slug: "school-stationery",
    subcategories: [
      { name: "Notebooks", slug: "notebooks" },
      { name: "Pens", slug: "pens" },
    ],
  });
  await Category.create({ name: "Art & Craft", slug: "art-and-craft", subcategories: [] });
});
after(() => server?.close());

const auth = (role) => (tokens[role] ? { authorization: `Bearer ${tokens[role]}` } : {});

/** POST /import with the CSV (string or bytes) and optional form fields. */
const importCsv = async (csv, fields = {}, { role = "Super Admin", filename = "products.csv", path: route = "/import" } = {}) => {
  const form = new FormData();
  form.append("file", new Blob([csv], { type: "text/csv" }), filename);
  for (const [k, v] of Object.entries(fields)) form.append(k, typeof v === "string" ? v : JSON.stringify(v));
  const res = await fetch(`${base}${route}`, { method: "POST", headers: auth(role), body: form });
  return { status: res.status, body: await res.json() };
};

const exportCsv = async (body = {}, role = "Super Admin") => {
  const res = await fetch(`${base}/export`, {
    method: "POST",
    headers: { ...auth(role), "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return { status: res.status, text: await res.text(), headers: res.headers };
};

const csv = (...lines) => lines.join("\r\n");
const bySku = (sku) => [...products.values()].find((p) => p.sku === sku);
const rowsOf = (body) => body.data.rows.map((r) => [r.row, r.action]);

const HEADER =
  "name,brand,category,subcategory,mrp,salePrice,stock,sku,description,images,status,lowStockThreshold,weightKg,gstRate,hsnCode,featured,bestSeller,newArrival,tags,slug";

// ── tests ───────────────────────────────────────────────────────────────────

describe("product CSV import: new products", () => {
  test("every template column is saved, and image links are downloaded to our storage", async () => {
    const res = await importCsv(
      csv(
        HEADER,
        '"Classmate Notebook A5, 200 pages",Classmate,School Stationery,Notebooks,₹120,99,50,CM-A5,"Ruled.\nSpiral bound.",https://img.test/a.jpg | https://img.test/b.png,Draft,5,0.25,12%,4820.0,yes,no,yes,"notebook, a5",classmate-a5',
      ),
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(rowsOf(res.body), [[2, "create"]]);
    assert.equal(res.body.data.created, 1);
    assert.equal(res.body.data.imported, 1);

    const p = bySku("CM-A5");
    assert.equal(p.name, "Classmate Notebook A5, 200 pages");
    assert.equal(p.description, "Ruled.\nSpiral bound.");
    assert.equal(p.mrp, 120);
    assert.equal(p.salePrice, 99);
    assert.equal(p.stock, 50);
    assert.equal(p.isActive, false);
    assert.equal(p.weightKg, 0.25);
    assert.equal(p.gstRate, 12);
    assert.equal(p.hsnCode, "4820");
    assert.equal(p.featured, true);
    assert.equal(p.bestSeller, false);
    assert.equal(p.newArrival, true);
    assert.deepEqual(p.tags, ["notebook", "a5"]);
    assert.equal(p.slug, "classmate-a5");
    assert.equal(p.subcategoryId, [...categories.values()][0].subcategories[0]._id);
    assert.equal(p.images.length, 2);
    assert.ok(p.images.every((u) => u.startsWith("https://cdn.test/product-image/")), p.images.join());
    assert.equal(p.thumbnail, p.images[0]);
    assert.deepEqual(downloads.calls, ["https://img.test/a.jpg", "https://img.test/b.png"]);
  });

  test("headers as people type them, semicolons, Image 1/Image 2 columns, Excel's Windows-1252 encoding", async () => {
    const text = csv(
      "Product Name;Brand;Category;MRP (Rs);Sale Price (₹);Stock Qty;SKU;Image 1;Image 2;Best Seller",
      "Café Sketch Pad;Camlin;Art & Craft;200;150;5;CAF-1;https://img.test/c.jpg;www.img.test/d.jpg;Y",
    ).replace("₹", "");
    const res = await importCsv(Buffer.from(text, "latin1"));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(rowsOf(res.body), [[2, "create"]]);
    const p = bySku("CAF-1");
    assert.equal(p.name, "Café Sketch Pad");
    assert.equal(p.bestSeller, true);
    assert.equal(p.images.length, 2);
    assert.ok(downloads.calls.includes("https://www.img.test/d.jpg"));
  });

  test("Google Drive share links are turned into direct downloads", async () => {
    downloads.calls.length = 0;
    const res = await importCsv(
      csv(
        "name,brand,category,mrp,salePrice,sku,images",
        "Drive Pen,Reynolds,Pens,20,15,DRV-1,https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing",
      ),
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.equal(res.body.data.created, 1);
    assert.deepEqual(downloads.calls, ["https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMnOp"]);
  });

  test("each bad row says what is wrong; good rows still import", async () => {
    const res = await importCsv(
      csv(
        "name,brand,category,mrp,salePrice,stock,sku,status,featured,images",
        "Good,Doms,Pens,10,8,1,OK-1,Active,no,",
        ",Doms,Pens,10,8,1,,,,",
        "Pricey,Doms,Pens,10,12,1,,,,",
        "Letters,Doms,Pens,ten,8,1,,,,",
        "Flag,Doms,Pens,10,8,1,,,maybe,",
        "Gone,Doms,Pens,10,8,1,,Out of Stock,,",
        "Nowhere,Doms,Garden,10,8,1,,,,",
        "Sci,Doms,Pens,10,8,1,8.90123E+12,,,",
        "Example,Doms,Pens,10,8,1,EXAMPLE-1,,,",
        "Many,Doms,Pens,10,8,1,,,,a.jpg|b.jpg|c.jpg|d.jpg|e.jpg|f.jpg|g.jpg|h.jpg|i.jpg",
        "Dup,Doms,Pens,10,8,1,OK-1,,,",
      ),
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const d = res.body.data;
    assert.equal(d.created, 1);
    assert.equal(d.failed, 10);
    const msg = Object.fromEntries(d.rows.filter((r) => r.action === "error").map((r) => [r.row, r.message]));
    assert.match(msg[3], /A new product needs: name/);
    assert.match(msg[4], /Sale price can't be more than the MRP/);
    assert.match(msg[5], /MRP must be a number \(found "ten"\)/);
    assert.match(msg[6], /featured must be yes or no/);
    assert.match(msg[7], /set stock to 0/);
    assert.match(msg[8], /Category "Garden" doesn't exist\. Use one of: School Stationery, Art & Craft/);
    assert.match(msg[9], /Excel turned the SKU into/);
    assert.match(msg[10], /example row from the template/);
    assert.match(msg[11], /at most 8 images/);
    assert.match(msg[12], /SKU OK-1 is already used in row 2/);
    // The failed row's own cells come back, for the "download failed rows" file.
    assert.deepEqual(d.rows.find((r) => r.row === 4).values.slice(0, 3), ["Pricey", "Doms", "Pens"]);
    // Older admin builds read `errors`.
    assert.deepEqual(d.errors.map((e) => e.row), [3, 4, 5, 6, 7, 8, 9, 10, 11, 12]);
  });

  test("an image that can't be downloaded fails only its row, naming the image", async () => {
    downloads.failing.set("https://img.test/missing.jpg", "nothing was found at the link (404)");
    const res = await importCsv(
      csv(
        "name,brand,category,mrp,salePrice,sku,images",
        "Has Image,Natraj,Pens,5,4,IMG-OK,https://img.test/ok.jpg",
        "Broken Image,Natraj,Pens,5,4,IMG-BAD,https://img.test/ok.jpg | https://img.test/missing.jpg",
      ),
    );
    const d = res.body.data;
    assert.deepEqual(rowsOf(res.body), [[2, "create"], [3, "error"]]);
    assert.equal(d.rows[1].message, "Image 2 (https://img.test/missing.jpg): couldn't download it: nothing was found at the link (404)");
    assert.equal(bySku("IMG-BAD"), undefined, "nothing half-saved");
    assert.equal(downloads.calls.filter((l) => l === "https://img.test/ok.jpg").length, 1, "same link downloaded once");
  });
});

describe("product CSV import: updating existing products", () => {
  test("a row with a known SKU updates only the filled-in cells", async () => {
    const before = bySku("CM-A5");
    const res = await importCsv(csv("sku,stock,salePrice,status", "CM-A5,75,95,Active"));
    assert.equal(res.status, 200, JSON.stringify(res.body));
    assert.deepEqual(rowsOf(res.body), [[2, "update"]]);
    assert.equal(res.body.data.updated, 1);
    const after = bySku("CM-A5");
    assert.equal(after.stock, 75);
    assert.equal(after.salePrice, 95);
    assert.equal(after.isActive, true);
    assert.equal(after.name, before.name);
    assert.deepEqual(after.images, before.images);
    assert.equal(after.description, before.description);
  });

  test("an update can't push the sale price above the stored MRP", async () => {
    const res = await importCsv(csv("sku,salePrice", "CM-A5,500"));
    assert.deepEqual(rowsOf(res.body), [[2, "error"]]);
    assert.match(res.body.data.rows[0].message, /can't be more than the MRP \(120\)/);
  });

  test("re-importing the same image links reuses the stored copies", async () => {
    downloads.calls.length = 0;
    const res = await importCsv(csv("sku,images", "CAF-1,https://img.test/c.jpg"));
    assert.deepEqual(rowsOf(res.body), [[2, "update"]]);
    assert.equal(res.body.data.images.reused, 1);
    assert.deepEqual(downloads.calls, []);
    assert.ok(importedImages.size >= 3);
  });

  test("an unknown id is an error instead of a silent new product", async () => {
    const res = await importCsv(csv("id,name,brand,category,mrp,salePrice", "p_nope,X,Y,Pens,1,1"));
    assert.match(res.body.data.rows[0].message, /No product has the id "p_nope"/);
  });
});

describe("check without saving (dry run)", () => {
  test("reports what would happen and changes nothing", async () => {
    const count = products.size;
    downloads.calls.length = 0;
    const res = await importCsv(
      csv(
        "name,brand,category,mrp,salePrice,sku,images",
        "New One,Apsara,Pens,12,10,NEW-1,https://img.test/new.jpg | pencil-front.jpg",
        "Updated,Apsara,Pens,12,10,CM-A5,",
        "Missing File,Apsara,Pens,12,10,NEW-2,not-attached.jpg",
      ),
      { imageFiles: ["Pencil-Front.JPG"] },
      { path: "/import/check" },
    );
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const d = res.body.data;
    assert.equal(d.dryRun, true);
    assert.deepEqual(rowsOf(res.body), [[2, "create"], [3, "update"], [4, "error"]]);
    assert.match(d.rows[2].message, /"not-attached\.jpg" isn't a link, and no image file with that name was attached/);
    assert.deepEqual(d.images.files, ["pencil-front.jpg"]);
    assert.equal(d.images.links, 1);
    assert.equal(d.imported, 0);
    assert.equal(products.size, count, "nothing saved");
    assert.deepEqual(downloads.calls, [], "nothing downloaded");
  });

  test("attached image files: the real import uses the URLs they were uploaded to", async () => {
    downloads.calls.length = 0;
    const res = await importCsv(csv("name,brand,category,mrp,salePrice,sku,images", "Pencil,Apsara,Pens,12,10,NEW-1,pencil-front.jpg"), {
      imageMap: { "Pencil-Front.JPG": "https://cdn.test/product-image/abc.jpg" },
    });
    assert.deepEqual(rowsOf(res.body), [[2, "create"]]);
    assert.deepEqual(bySku("NEW-1").images, ["https://cdn.test/product-image/abc.jpg"]);
    assert.deepEqual(downloads.calls, []);
  });
});

describe("file problems", () => {
  test("an Excel .xlsx file is refused with how to save it as CSV", async () => {
    const res = await importCsv(Buffer.from("504b030414000600", "hex"), {}, { filename: "products.xlsx" });
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /Save As → "CSV UTF-8/);
  });

  test("a file without a header row says which columns are needed", async () => {
    const res = await importCsv(csv("Notebook,Classmate,120,99", "Pen,Cello,10,8"));
    assert.equal(res.status, 400);
    assert.match(res.body.error.message, /Expected at least: name, brand, category, mrp, salePrice/);
  });

  test("unknown columns are reported, not silently dropped", async () => {
    const res = await importCsv(csv("sku,stock,colour", "CM-A5,80,red"));
    assert.deepEqual(rowsOf(res.body), [[2, "update"]]);
    assert.deepEqual(res.body.data.warnings, ['Column "colour" isn\'t a product field and was ignored.']);
  });

  test("an empty file is not an error, just nothing to do", async () => {
    const res = await importCsv(HEADER);
    assert.equal(res.status, 200);
    assert.equal(res.body.data.total, 0);
  });
});

describe("export", () => {
  test("exports every product in the import format, filters apply, test products stay out", async () => {
    await Product.create({
      name: "Test Mode Item",
      brand: "T",
      slug: "test-mode-item",
      categoryId: [...categories.values()][0]._id,
      mrp: 10,
      salePrice: 10,
      isTest: true,
    });
    const res = await exportCsv();
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition"), /attachment; filename="carnet-products-\d{4}-\d{2}-\d{2}\.csv"/);
    const lines = res.text.replace(/^﻿/, "").split("\r\n").filter(Boolean);
    assert.equal(lines[0], `id,${HEADER}`);
    assert.ok(!res.text.includes("Test Mode Item"));
    assert.ok(res.text.includes('"Classmate Notebook A5, 200 pages"'));
    assert.ok(res.text.includes('"Ruled.\nSpiral bound."'));

    const pens = await exportCsv({ category: "Art & Craft" });
    assert.equal(pens.text.replace(/^﻿/, "").trim().split("\r\n").length, 2, pens.text);
  });

  test("an edited export imports back as updates, without re-downloading images", async () => {
    downloads.calls.length = 0;
    const exported = (await exportCsv()).text.replace(/^﻿/, "");
    const edited = exported.replace(/,120,95,(\d+),CM-A5,/, ",130,110,$1,CM-A5,");
    assert.notEqual(edited, exported, "price cells found");
    const res = await importCsv(edited);
    assert.equal(res.status, 200, JSON.stringify(res.body));
    const d = res.body.data;
    assert.equal(d.failed, 0, JSON.stringify(d.rows.filter((r) => r.action === "error")));
    assert.equal(d.created, 0);
    assert.equal(d.updated, d.total);
    assert.equal(bySku("CM-A5").mrp, 130);
    assert.equal(bySku("CM-A5").salePrice, 110);
    assert.deepEqual(downloads.calls, []);
  });

  test("permissions: read-only roles may export but not import", async () => {
    assert.equal((await exportCsv({}, "Support")).status, 200);
    const res = await importCsv(csv("sku,stock", "CM-A5,1"), {}, { role: "Support" });
    assert.equal(res.status, 403);
    assert.equal((await exportCsv({}, "nobody")).status, 401);
  });
});
