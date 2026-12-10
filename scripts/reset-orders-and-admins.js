/**
 * Delete all ORDER data and every admin account except Super Admins.
 * Customers, products, categories and store settings are not touched.
 *
 *   node scripts/reset-orders-and-admins.js                         # DRY RUN
 *   node scripts/reset-orders-and-admins.js --apply --confirm=<db>  # back up, then delete
 *
 * Options
 *   --keep-bulk    Keep bulk order requests (deleted by default — they are orders).
 *
 * Deletes
 *   orders, refunds, returns, coupon usages, COD collections / reconciliations,
 *   bulk order requests, and the notifications that point at them (customer
 *   "order shipped" etc. and admin "new order" bell entries) — otherwise those
 *   rows would open an order that no longer exists.
 *   Admin accounts whose role is not "Super Admin", and their login sessions.
 *
 * Keeps
 *   Super Admin accounts and sessions, customers (accounts, addresses, carts,
 *   wishlists), products, categories, banners, coupons, reviews, support
 *   tickets, settings, invoice counters (GST numbers are never reissued).
 *
 * Every deleted document is written to backups/orders-admins-<ts>/*.jsonl
 * first; a short backup stops the run before anything is deleted.
 */
import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import env from "../src/config/env.js";

const { EJSON } = mongoose.mongo.BSON;
const KEEP_ROLE = "Super Admin";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const KEEP_BULK = args.includes("--keep-bulk");
const confirmArg = args.find((a) => a.startsWith("--confirm="))?.split("=")[1];
const pad = (s, n) => String(s).padEnd(n);
const log = (...a) => console.log(...a);

/** Customer notifications that are about an order, payment, refund or return. */
const ORDER_NOTIFICATION_TYPES = /^(order_|payment_|refund_|return_|review_request$|reorder_reminder$|bulk_request$)/;

const run = async () => {
  await mongoose.connect(env.MONGO_URI, { serverSelectionTimeoutMS: 15_000 });
  const db = mongoose.connection.db;
  const dbName = db.databaseName;
  log(`\n${APPLY ? "APPLY" : "DRY RUN"} — delete order data and non-Super-Admin accounts`);
  log(`Database: ${dbName}  @  ${mongoose.connection.host}\n${"─".repeat(78)}`);

  if (APPLY && confirmArg !== dbName) {
    log(`\nRefusing to delete: pass --confirm=${dbName} to confirm this database.\n`);
    await mongoose.disconnect();
    process.exit(2);
  }

  const admins = await db.collection("adminusers").find({}, { projection: { _id: 1, role: 1, email: 1 } }).toArray();
  const supers = admins.filter((a) => a.role === KEEP_ROLE);
  const others = admins.filter((a) => a.role !== KEEP_ROLE);
  if (supers.length === 0) {
    // Deleting every other admin would lock everyone out of the admin panel.
    throw new Error(`No "${KEEP_ROLE}" account exists — refusing to delete admins.`);
  }
  const otherIds = others.map((a) => a._id);

  const targets = [
    { name: "orders", filter: {}, what: "orders" },
    { name: "refunds", filter: {}, what: "refunds" },
    { name: "returns", filter: {}, what: "returns" },
    { name: "couponusages", filter: {}, what: "coupon usage by orders" },
    { name: "codcollections", filter: {}, what: "COD collections" },
    { name: "codreconciliations", filter: {}, what: "COD reconciliations" },
    ...(KEEP_BULK ? [] : [{ name: "bulkinquiries", filter: {}, what: "bulk order requests" }]),
    { name: "notifications", filter: { type: { $regex: ORDER_NOTIFICATION_TYPES.source } }, what: "customer order/payment/return notifications" },
    { name: "adminnotifications", filter: { type: { $in: ["order", "return", "payment"] } }, what: "admin bell: order/return/payment" },
    { name: "adminusers", filter: { _id: { $in: otherIds }, role: { $ne: KEEP_ROLE } }, what: `admin accounts that are not ${KEEP_ROLE}` },
    { name: "refreshtokens", filter: { userId: { $in: otherIds } }, what: "login sessions of those admins" },
  ];

  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  for (const t of targets) t.count = existing.has(t.name) ? await db.collection(t.name).countDocuments(t.filter) : 0;

  log("DELETE");
  for (const t of targets) log(`  ${pad(t.name, 20)} ${pad(t.count, 8)} ${t.what}`);
  if (others.length) {
    const byRole = others.reduce((m, a) => ((m[a.role] = (m[a.role] ?? 0) + 1), m), {});
    log(`  ${"".padEnd(29)}roles: ${Object.entries(byRole).map(([r, n]) => `${r} ×${n}`).join(", ")}`);
  }

  const count = (n) => (existing.has(n) ? db.collection(n).countDocuments() : 0);
  log("\nKEEP");
  log(`  ${pad("adminusers", 20)} ${pad(supers.length, 8)} ${KEEP_ROLE}: ${supers.map((a) => a.email).join(", ")}`);
  for (const [n, what] of [
    ["users", "customers"],
    ["addresses", "customer addresses"],
    ["carts", "carts"],
    ["products", "products"],
    ["categories", "categories"],
    ["settings", "store settings"],
    ["counters", "invoice / bulk number sequences"],
  ]) log(`  ${pad(n, 20)} ${pad(await count(n), 8)} ${what}`);
  if (KEEP_BULK) log(`  ${pad("bulkinquiries", 20)} ${pad(await count("bulkinquiries"), 8)} bulk order requests (--keep-bulk)`);

  const todo = targets.filter((t) => t.count > 0);
  log(`\n${todo.reduce((s, t) => s + t.count, 0)} document(s) in ${todo.length} collection(s) would be deleted.`);
  if (!APPLY) {
    log(`\nDry run only. To delete, run:\n  node scripts/reset-orders-and-admins.js --apply --confirm=${dbName}\n`);
    await mongoose.disconnect();
    return;
  }

  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const dir = path.join(root, "backups", `orders-admins-${new Date().toISOString().replace(/[:.]/g, "-")}`);
  mkdirSync(dir, { recursive: true });
  log(`\nBacking up to ${dir}`);
  for (const t of todo) {
    const out = createWriteStream(path.join(dir, `${t.name}.jsonl`), { encoding: "utf8" });
    let n = 0;
    for await (const doc of db.collection(t.name).find(t.filter)) {
      out.write(EJSON.stringify(doc, { relaxed: false }) + "\n");
      n += 1;
    }
    await new Promise((res, rej) => out.end((e) => (e ? rej(e) : res())));
    // New orders can arrive while this runs; never delete more than was saved.
    if (n < t.count) throw new Error(`Backup of ${t.name} wrote ${n} of ${t.count} — nothing deleted.`);
    log(`  ✓ ${pad(t.name, 20)} ${n}`);
  }

  log("\nDeleting");
  for (const t of todo) {
    const r = await db.collection(t.name).deleteMany(t.filter);
    log(`  ✓ ${pad(t.name, 20)} ${r.deletedCount}`);
  }
  const left = await db.collection("adminusers").find({}, { projection: { email: 1, role: 1 } }).toArray();
  log(`\nDone. Admin accounts now: ${left.map((a) => `${a.email} (${a.role})`).join(", ")}`);
  log(`Backup: ${dir}\n`);
  await mongoose.disconnect();
};

run().catch(async (err) => {
  console.error("\nFAILED:", err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
