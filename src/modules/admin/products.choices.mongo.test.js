import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

/**
 * Where the product sheet (CSV) meets products in sizes and colours, and the
 * reports meet the shop's own days: the real services on a real MongoDB.
 *
 * Uses a database of its own on THIS computer, dropped at the end; it refuses
 * any other host, and is skipped when no local MongoDB is running.
 */

const target = new URL(process.env.TEST_MONGO_URI ?? "mongodb://127.0.0.1:27017");
if (!["127.0.0.1", "localhost"].includes(target.hostname)) throw new Error("These tests only run on a local MongoDB");
target.pathname = `/carnet_test_csv_${process.pid}_${Date.now()}`;

const here = path.dirname(fileURLToPath(import.meta.url));
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: path.resolve(here, "../../../.env.does-not-exist"),
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  MONGO_URI: target.href,
  CRON_ENABLED: "false",
  // Only so that links to cdn.test count as our own storage; nothing is sent.
  CDN_BASE_URL: "https://cdn.test",
  AWS_ACCESS_KEY_ID: "test",
  AWS_SECRET_ACCESS_KEY: "test",
  S3_BUCKET: "test",
});

const reachable = await mongoose
  .createConnection(target.href, { serverSelectionTimeoutMS: 1500 })
  .asPromise()
  .then((c) => c.close().then(() => true))
  .catch(() => false);

const { connectDatabase } = await import("../../config/database.js");
const { default: Product } = await import("../product/product.model.js");
const { default: Category } = await import("../category/category.model.js");
const { default: Order } = await import("../order/order.model.js");
const products = await import("./products/products.service.js");
const { createProductSchema, updateProductSchema } = await import("./products/products.validation.js");
const { importProducts, exportProducts } = await import("./products/products.import.js");
const inventory = await import("./inventory/inventory.service.js");
const analytics = await import("./analytics/analytics.service.js");
const cod = await import("./cod/cod.service.js");
const { startOfShopDay } = await import("../../utils/shopDay.js");

const add = (body) => products.create(createProductSchema.parse({ category: "Books", brand: "Vision", ...body }));
const change = (id, body) => products.update(id, updateProductSchema.parse(body));

const downloads = [];
const sheet = (text, extra = {}) =>
  importProducts({ file: { buffer: Buffer.from(text) }, ...extra }, undefined, {
    fetchImage: async (link) => { downloads.push(link); return { buffer: Buffer.from("x"), mime: "image/png" }; },
    storeImage: async () => ({ url: "https://cdn.test/new.png" }),
  });

const SIZE = { key: "size", label: "Size", values: [{ value: "A4" }, { value: "A5" }] };
const COLOUR = {
  key: "color", label: "Colour", style: "colors",
  values: [
    { value: "Red", hex: "#FF0000", images: ["https://cdn.test/red.png"] },
    { value: "Blue", hex: "#0000FF", images: ["https://cdn.test/blue.png"] },
  ],
};
const option = (options, stock, salePrice, mrp = 200) => ({ type: "option", options, stock, salePrice, mrp });
const stored = async (id) => {
  const { updatedAt: _u, ...p } = await Product.findById(id).lean();
  return p;
};

describe("the product sheet and products in sizes and colours", { skip: !reachable && "no local MongoDB" }, () => {
  let register;
  let sized;
  let plain;

  before(async () => {
    await connectDatabase();
    await Category.create({ name: "Books", slug: "books", subcategories: [] });
    register = await add({
      name: "Vision Register", sku: "REG", mrp: 200, salePrice: 100, kind: "book", optionGroups: [SIZE, COLOUR],
      variants: [
        option({ size: "A4", color: "Red" }, 5, 150),
        option({ size: "A4", color: "Blue" }, 6, 150),
        { ...option({ size: "A5", color: "Red" }, 7, 100), sku: "REG-A5-RED" },
      ],
    });
    sized = await add({
      name: "Long Book", sku: "LONG", mrp: 80, salePrice: 40, images: ["https://cdn.test/long.png"], optionGroups: [SIZE],
      variants: [option({ size: "A4" }, 3, 60, 80), option({ size: "A5" }, 4, 40, 45)],
    });
    plain = await add({ name: "Pencil", sku: "PEN", mrp: 10, salePrice: 8, stock: 20 });
  });
  after(async () => {
    assert.ok(mongoose.connection.name.startsWith("carnet_test_"));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });

  test("the form saves sizes and colours without a web address typed, and the same name twice", async () => {
    assert.equal(register.slug, "vision-register");
    assert.deepEqual([register.stock, register.salePrice, register.imageUrl], [18, 100, "https://cdn.test/red.png"]);
    const again = await add({ name: "Vision Register", mrp: 200, salePrice: 100 });
    assert.equal(again.slug, "vision-register-2");
    await products.remove(again.id);
  });

  test("a downloaded sheet sent back unchanged changes nothing", async () => {
    const before = await Promise.all([register, sized, plain].map((p) => stored(p.id)));
    const { content, count } = await exportProducts();
    assert.equal(count, 3);
    const r = await sheet(content);
    assert.deepEqual([r.updated, r.created, r.failed], [3, 0, 0], JSON.stringify(r.errors));
    assert.deepEqual(r.rows.map((x) => x.note).filter(Boolean), []);
    assert.deepEqual(await Promise.all([register, sized, plain].map((p) => stored(p.id))), before);
    assert.deepEqual(downloads, []);
    // Also when a colour's photo is still on someone else's website.
    const outside = await add({
      name: "Outside", sku: "OUT", mrp: 9, salePrice: 9,
      optionGroups: [{ ...COLOUR, values: [{ value: "Red", images: ["https://shop.test/r.png"] }, { value: "Blue" }] }],
      variants: [option({ color: "Red" }, 1, 9, 9), option({ color: "Blue" }, 1, 9, 9)],
    });
    const same = await sheet("sku,brand,stock,images\nOUT,Vision,2,https://shop.test/r.png\n");
    assert.deepEqual([same.updated, same.rows[0].note, downloads.length], [1, undefined, 0]);
    await products.remove(outside.id);
  });

  test("stock in the sheet: set for a plain product, never spread over sizes", async () => {
    const r = await sheet("sku,stock\nPEN,55\nREG,500\n");
    assert.deepEqual([r.updated, r.failed], [1, 1]);
    assert.match(r.errors[0].message, /comes in sizes or colours, each with its own stock/);
    assert.equal((await stored(plain.id)).stock, 55);
    const both = await sheet("sku,stock,description\nREG,500,Hard cover\n");
    assert.equal(both.updated, 1);
    assert.match(both.rows[0].note, /The stock stays as it is/);
    const p = await stored(register.id);
    assert.deepEqual([p.description, p.stock, p.variants.map((v) => v.stock)], ["Hard cover", 18, [5, 6, 7]]);
  });

  test("the check step says the same before anything is saved", async () => {
    const r = await sheet("sku,stock,brand\nREG,9,Classmate\n", { dryRun: true });
    assert.match(r.rows[0].note, /The stock stays as it is/);
    assert.equal((await stored(register.id)).brand, "Vision");
  });

  test("a new price moves every size by the same amount, never above its MRP", async () => {
    assert.equal((await sheet("sku,salePrice\nLONG,45\n")).updated, 1);
    let p = await stored(sized.id);
    assert.deepEqual([p.salePrice, p.variants.map((v) => v.salePrice)], [45, [65, 45]]);
    const r = await sheet("sku,mrp,salePrice\nLONG,80,50\n");
    assert.match(r.errors[0].message, /A5: the sale price can't be more than the MRP/);
    p = await stored(sized.id);
    assert.deepEqual([p.salePrice, p.variants.map((v) => v.salePrice)], [45, [65, 45]]);
  });

  test("the SKU of one size does not become a new product", async () => {
    const r = await sheet("sku,name,brand,category,mrp,salePrice,stock\nREG-A5-RED,Register,Vision,Books,200,100,4\n");
    assert.deepEqual([r.created, r.failed], [0, 1]);
    assert.match(r.errors[0].message, /Vision Register \(A5 · Red\)/);
  });

  test("photos: each colour keeps its own; one in sizes only takes the new ones", async () => {
    downloads.length = 0;
    const r = await sheet("sku,brand,images\nREG,Vision,https://shop.test/a.png\nLONG,Vision,https://shop.test/b.png\n");
    assert.equal(r.updated, 2, JSON.stringify(r.errors));
    assert.match(r.rows[0].note, /The photos stay as they are/);
    assert.deepEqual(downloads, ["https://shop.test/b.png"]);
    assert.deepEqual((await stored(register.id)).images, ["https://cdn.test/red.png"]);
    assert.deepEqual((await stored(sized.id)).images, ["https://cdn.test/new.png"]);
  });

  test("the stock sheet: one size by its SKU, and the total follows", async () => {
    const r = await inventory.importCsv('name,sku,stock\n"Register, red",REG-A5-RED,"1,000"\nx,PEN,3\ny,REG,4\nz,NOPE,1\n');
    assert.equal(r.imported, 2);
    assert.deepEqual(r.errors.map((e) => [e.row, e.message]), [
      [4, "Comes in sizes or colours: use the SKU of each one"],
      [5, 'Unknown SKU "NOPE"'],
    ]);
    const p = await stored(register.id);
    assert.deepEqual([p.stock, p.variants[2].stock], [1011, 1000]);
  });

  test("a size above its MRP is refused; a product with an old wrong price can still be hidden", async () => {
    await assert.rejects(
      add({ name: "X", mrp: 100, salePrice: 90, optionGroups: [SIZE], variants: [option({ size: "A4" }, 1, 120, 100), option({ size: "A5" }, 1, 90, 100)] }),
      /A4: the sale price can't be more than the MRP/,
    );
    await Product.updateOne({ _id: plain.id }, { $set: { mrp: 5 } });
    assert.equal((await change(plain.id, { status: "Draft" })).status, "Draft");
    await assert.rejects(change(plain.id, { salePrice: 7 }), /can't be more than the MRP/);
  });

  test("reports: an order at 00:10 counts for that day and month in the shop", async () => {
    const order = (id, placedAt, total, method) => ({
      _id: id, orderNumber: id, userId: "u1", status: "placed", placedAt: new Date(placedAt), total, items: [], address: { name: "Asha", line1: "1 Bazaar", city: "Godhra" }, payment: { method, status: "paid" },
    });
    await Order.collection.insertMany([
      order("O1", "2026-02-28T18:40:00Z", 100, "cod"), // 1 March, 00:10 in India
      order("O2", "2026-03-10T18:20:00Z", 40, "razorpay"), // 10 March, 23:50
      order("O3", "2026-03-10T18:40:00Z", 7, "cod"), // 11 March, 00:10
    ]);
    const q = { range: "custom", from: "2026-03-01", to: "2026-03-10" };
    const days = await analytics.dailyRevenue(q);
    assert.equal(days.length, 10);
    assert.deepEqual([days[0].isoDate, days[0].revenue, days[0].orders], ["2026-03-01", 100, 1]);
    assert.deepEqual([days[9].isoDate, days[9].current], ["2026-03-10", 40]);
    assert.equal((await analytics.kpis(q)).totalRevenue, 140);
    assert.deepEqual(await analytics.prepaidVsCod(q), [{ month: "Mar", prepaid: 40, cod: 100 }]);
    assert.equal((await analytics.prepaidVsCod({ ...q, from: "2025-12-31" })).length, 4);
    assert.equal((await analytics.prepaidVsCod({})).length, 6);
  });

  test("cash: what came in today is part of this month, and the list shows the same day", async () => {
    const at = new Date(startOfShopDay().getTime() + 600_000); // 00:10 today
    await Order.collection.insertOne({
      _id: "C1", orderNumber: "CN-1", userId: "u1", status: "delivered", placedAt: at, total: 90, items: [], address: { name: "Asha", line1: "1 Bazaar", city: "Godhra" }, payment: { method: "cod", status: "paid" },
    });
    const day = new Date(at.getTime() + 5.5 * 3_600_000).toISOString().slice(0, 10);
    const s = await cod.summary({ date: day });
    assert.deepEqual([s.codOrdersToday, s.cashCollectedToday, s.thisMonth], [1, 90, 90]);
    const { data } = await cod.list({ date: day });
    assert.deepEqual(data.map((r) => [r.orderNumber, r.collectionStatus]), [["CN-1", "Collected"]]);
    assert.equal((await cod.list({ search: "cn-1" })).data.length, 1);
  });
});
