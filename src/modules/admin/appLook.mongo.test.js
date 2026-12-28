import { test, describe, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

/**
 * How the app looks, chosen in the admin: the top of the home page (picture
 * banner or colour header) and the product page. Over HTTP on a real MongoDB,
 * a database of its own on THIS computer, dropped at the end.
 */

const target = new URL(process.env.TEST_MONGO_URI ?? "mongodb://127.0.0.1:27017");
if (!["127.0.0.1", "localhost"].includes(target.hostname)) throw new Error("These tests only run on a local MongoDB");
target.pathname = `/carnet_test_look_${process.pid}_${Date.now()}`;

const here = path.dirname(fileURLToPath(import.meta.url));
Object.assign(process.env, {
  DOTENV_CONFIG_PATH: path.resolve(here, "../../../.env.does-not-exist"),
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  MONGO_URI: target.href,
  CRON_ENABLED: "false",
});

const reachable = await mongoose
  .createConnection(target.href, { serverSelectionTimeoutMS: 1500 })
  .asPromise()
  .then((c) => c.close().then(() => true))
  .catch(() => false);

const { default: app } = await import("../../app.js");
const { connectDatabase } = await import("../../config/database.js");
const { signAccessToken } = await import("../../utils/jwt.js");
const { default: Banner } = await import("../coupon/offer.model.js");
const { default: Product } = await import("../product/product.model.js");
const { default: Category } = await import("../category/category.model.js");
const { BACKDROPS, autoBackdrop } = await import("../product/backdrop.js");
const { default: AdminUser } = await import("./models/adminUser.model.js");

const DAY = 86_400_000;
const iso = (days) => new Date(Date.now() + days * DAY).toISOString();

describe("how the app looks", { skip: !reachable && "no local MongoDB" }, () => {
  let server;
  let base;
  const tokens = {};

  const call = async (method, url, body, who = "owner") => {
    const res = await fetch(`${base}${url}`, {
      method,
      headers: { ...(who ? { authorization: `Bearer ${tokens[who]}` } : {}), ...(body ? { "content-type": "application/json" } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    const json = await res.json().catch(() => null);
    return { status: res.status, data: json?.data ?? json, error: json?.error };
  };
  /** What the app shows at the top of its home page. */
  const top = async (headers = true) => (await call("GET", `/v1/home/banners${headers ? "?headers=1" : ""}`, null, null)).data.hero.map((b) => b.title);
  const add = async (body) => {
    const r = await call("POST", "/v1/admin/banners", { placement: "home_hero", ...body });
    assert.equal(r.status, 201, JSON.stringify(r.error));
    return r.data;
  };

  before(async () => {
    await connectDatabase();
    for (const [key, role] of [["owner", "Super Admin"], ["support", "Support"], ["catalogue", "Catalogue Manager"]]) {
      const u = await AdminUser.create({ _id: `AU_${key}`, name: key, email: `${key}@test.local`, passwordHash: "x", role });
      tokens[key] = (await signAccessToken(u._id, { kind: "admin" })).token;
    }
    await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
    base = `http://127.0.0.1:${server.address().port}`;
    const probe = await call("GET", "/v1/admin/banners");
    assert.equal(probe.status, 200, JSON.stringify(probe.error));
  });
  after(async () => {
    server?.closeAllConnections();
    server?.close();
    assert.ok(mongoose.connection.name.startsWith("carnet_test_"));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
  beforeEach(() => Banner.deleteMany({}));

  test("banners from before stay as they are, for every app version", async () => {
    await Banner.collection.insertOne({ _id: "old", placement: "home_hero", title: "Old", imageUrl: "https://x.test/a.png", isActive: true, sortOrder: 0, createdAt: new Date() });
    const { data } = await call("GET", "/v1/home/banners?headers=1", null, null);
    assert.equal(data.hero[0].layout, "picture");
    assert.equal(data.hero[0].look, undefined);
    assert.deepEqual([await top(), await top(false)], [["Old"], ["Old"]]);
  });

  test("a colour header takes the top; an app that cannot draw it keeps the picture", async () => {
    await add({ title: "Picture", imageUrl: "https://x.test/a.png", isDefault: true });
    const h = await add({ title: "Merry Christmas", subtitle: "Perfect for gifting", ctaText: "Shop now", layout: "header", look: { background: "#8FE8BF" }, isDefault: true });
    // What was not chosen has a sensible colour.
    assert.deepEqual(h.look, { background: "#8FE8BF", shape: "#FFFFFF", star: "#FF8F6B", button: null, picture: "cutout" });
    assert.deepEqual([await top(), await top(false)], [["Merry Christmas"], ["Picture"]]);
    const { data } = await call("GET", "/v1/home/banners?headers=1", null, null);
    assert.equal(data.hero[0].look.background, "#8FE8BF");
    const list = (await call("GET", "/v1/admin/banners")).data;
    assert.deepEqual(list.map((b) => [b.title, b.showing]), [["Merry Christmas", true], ["Picture", false]]);
  });

  test("a scheduled picture takes over from the usual header, and hands it back", async () => {
    await add({ title: "Usual", layout: "header", isDefault: true });
    const sale = await add({ title: "Sale", imageUrl: "https://x.test/s.png", startsAt: iso(-1), expiresAt: iso(1) });
    assert.deepEqual(await top(), ["Sale"]);
    await call("PATCH", `/v1/admin/banners/${sale.id}`, { expiresAt: iso(-0.5) });
    assert.deepEqual(await top(), ["Usual"]);
  });

  test("several pictures are still a slideshow, without the headers in between", async () => {
    await add({ title: "H", layout: "header" });
    await add({ title: "A", imageUrl: "https://x.test/a.png" });
    await add({ title: "B", imageUrl: "https://x.test/b.png" });
    assert.deepEqual(await top(), ["B", "A"]);
  });

  test("one tap changes the look, and says what it had to switch off", async () => {
    await add({ title: "Usual picture", imageUrl: "https://x.test/a.png", isDefault: true });
    assert.equal((await call("POST", "/v1/admin/banners/use", { layout: "header" })).data.banner, null);
    const h = await add({ title: "Header", layout: "header" });
    assert.deepEqual(await top(), ["Header"]);
    const back = (await call("POST", "/v1/admin/banners/use", { layout: "picture" })).data;
    assert.deepEqual([back.banner.title, back.switchedOff], ["Usual picture", ["Header"]]);
    assert.deepEqual(await top(), ["Usual picture"]);
    // An ended, switched-off one comes back to life.
    await call("PATCH", `/v1/admin/banners/${h.id}`, { expiresAt: iso(-1) });
    const again = (await call("POST", "/v1/admin/banners/use", { layout: "header" })).data;
    assert.deepEqual([again.banner.title, again.banner.expiresAt, again.switchedOff], ["Header", null, []]);
    assert.deepEqual(await top(), ["Header"]);
    // Or one certain banner.
    const other = await add({ title: "Other", layout: "header" });
    assert.deepEqual(await top(), ["Other"]);
    await call("POST", "/v1/admin/banners/use", { id: h.id });
    assert.deepEqual(await top(), ["Header"]);
    assert.equal((await call("POST", "/v1/admin/banners/use", { id: "gone" })).status, 404);
    assert.equal((await call("POST", "/v1/admin/banners/use", {})).status, 400);
    assert.ok(other.id);
  });

  test("a heading that would not fit, a wrong place and a wrong colour are explained", async () => {
    const send = (b) => call("POST", "/v1/admin/banners", { placement: "home_hero", layout: "header", title: "x", ...b });
    assert.match((await send({ title: "x".repeat(41) })).error.message, /under 40 letters/);
    assert.match((await send({ placement: "offers" })).error.message, /top of the home page/);
    assert.match((await send({ look: { background: "yellow" } })).error.message, /#1A2B3C/);
    const ok = await add({ title: "Short", layout: "header" });
    assert.equal((await call("PATCH", `/v1/admin/banners/${ok.id}`, { title: "y".repeat(41) })).status, 400);
  });

  test("the look of the product page reaches the app at once", async () => {
    const look = async () => (await call("GET", "/v1/config", null, null)).data.look;
    assert.deepEqual(await look(), { productPage: "classic" });
    // Whoever makes the banners may choose it; support staff may not.
    assert.equal((await call("PATCH", "/v1/admin/app-look", { productPage: "colour" }, "support")).status, 403);
    assert.equal((await call("PATCH", "/v1/admin/app-look", { productPage: "colour" }, "catalogue")).data.productPage, "colour");
    assert.deepEqual(await look(), { productPage: "colour" });
    assert.equal((await call("PATCH", "/v1/admin/app-look", { productPage: "neon" })).status, 400);
    // Saving the shop's settings leaves it alone.
    await call("PATCH", "/v1/admin/settings", { general: { storeAddress: "Godhra" } });
    assert.deepEqual(await look(), { productPage: "colour" });
  });

  test("every product has a colour of its own; the shop's choice wins", async () => {
    await Category.create({ name: "Books", slug: "books", subcategories: [] });
    const make = (name, extra) => call("POST", "/v1/admin/products", { name, brand: "Vision", category: "Books", mrp: 10, salePrice: 9, stock: 1, ...extra });
    const a = (await make("Auto")).data;
    const b = (await make("Chosen", { backdrop: "#123ABC" })).data;
    assert.deepEqual([a.backdrop, a.autoBackdrop], [null, autoBackdrop(a.id)]);
    const seen = async (id) => (await call("GET", `/v1/products/${id}`, null, null)).data;
    const colour = (p) => (p.product ?? p).backdrop;
    assert.ok(BACKDROPS.includes(colour(await seen(a.id))));
    assert.equal(colour(await seen(b.id)), "#123ABC");
    assert.equal((await call("GET", "/v1/admin/app-look")).data.withoutColour, 1);

    assert.equal((await call("PATCH", "/v1/admin/products/backdrops", { items: [{ id: a.id, backdrop: "#AABBCC" }] })).data.matched, 1);
    assert.equal(colour(await seen(a.id)), "#AABBCC");
    // Another edit keeps it, null gives it back to the app.
    await call("PATCH", `/v1/admin/products/${a.id}`, { name: "Auto 2" });
    assert.equal(colour(await seen(a.id)), "#AABBCC");
    await call("PATCH", `/v1/admin/products/${a.id}`, { backdrop: null });
    assert.equal(colour(await seen(a.id)), autoBackdrop(a.id));
    assert.equal((await call("PATCH", `/v1/admin/products/${a.id}`, { backdrop: "red" })).status, 400);
    assert.equal((await call("GET", `/v1/admin/products/${a.id}/photo`)).status, 404);
    // A photo on a private address is never fetched.
    await Product.updateOne({ _id: a.id }, { $set: { thumbnail: "http://127.0.0.1:1/x.png" } });
    assert.equal((await call("GET", `/v1/admin/products/${a.id}/photo`)).error.code, "PHOTO_UNREADABLE");
  });

  test("the automatic colours are spread out", () => {
    const used = new Map();
    for (let i = 0; i < 1000; i += 1) {
      const c = autoBackdrop(`p_01MAYAN39DJMDKQT${i}`);
      used.set(c, (used.get(c) ?? 0) + 1);
    }
    assert.equal(used.size, BACKDROPS.length);
    assert.ok(Math.max(...used.values()) < 200);
  });
});
