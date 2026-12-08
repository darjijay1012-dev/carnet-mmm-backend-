/**
 * Wipe the store's customer, catalogue and order data before loading the real
 * catalogue — keeping admin accounts and store configuration.
 *
 *   node scripts/reset-store-data.js                         # DRY RUN: counts only
 *   node scripts/reset-store-data.js --apply --confirm=<db>  # back up, then delete
 *
 * Options
 *   --confirm=<db>     Required with --apply: the database name, typed out, so
 *                      a run against the wrong database cannot happen by habit.
 *   --keep=a,b         Also keep these WIPE collections (e.g. --keep=categories,banners).
 *   --reset-counters   Also reset the number sequences (invoice / bulk request).
 *                      Off by default: GST invoice numbers must not be re-issued,
 *                      and real invoices may already exist.
 *
 * Safety
 *   - Reads MONGO_URI from .env (the same database the API uses) and prints the
 *     host and database name before doing anything.
 *   - Every document it deletes is first written to backups/reset-<timestamp>/
 *     <collection>.jsonl (Extended JSON, one document per line). If a backup
 *     count does not match, the run stops before deleting anything.
 *   - Collections not listed below are reported and never touched.
 *   - Uses deleteMany, not drop: indexes stay, so the API keeps working.
 *   - Product images in the R2 bucket are not touched.
 */
import { createWriteStream, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import env from "../src/config/env.js";

const { EJSON } = mongoose.mongo.BSON;

/** Configuration and admin data: never deleted. */
const KEEP = {
  adminusers: "admin accounts",
  settings: "store settings (payments, shipping, general)",
  appconfigs: "app config (min version, maintenance, feature flags)",
  test_mode_config: "admin Test Mode settings",
  jobconfigs: "automation schedules",
  zones: "delivery zones",
  faqs: "help-centre FAQs",
  quickreplies: "admin canned replies",
};

/** Store data: backed up, then deleted. */
const WIPE = {
  // customers
  users: "customer accounts",
  addresses: "customer addresses",
  carts: "carts",
  wishlists: "wishlists",
  emailotps: "pending sign-in codes",
  refreshtokens: "customer sessions (admin sessions are kept)",
  notifications: "in-app notifications",
  pushnotifications: "push notification records",
  pushdispatches: "push send log",
  supporttickets: "support tickets",
  supportmessages: "support ticket messages",
  reviews: "product reviews",
  // catalogue
  products: "products",
  categories: "categories",
  inventorymovements: "stock movement history",
  pricesnapshots: "price history",
  trendingsearches: "search trends",
  banners: "home banners / offers",
  flashsales: "flash sales",
  coupons: "coupons",
  // orders & money
  orders: "orders",
  refunds: "refunds",
  returns: "returns",
  couponusages: "coupon usage",
  codcollections: "COD collections",
  codreconciliations: "COD reconciliations",
  bulkinquiries: "bulk order requests",
  // logs
  jobruns: "automation run history",
  auditlogs: "admin audit log",
  adminnotifications: "admin bell notifications",
};

const COUNTERS = "counters";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const RESET_COUNTERS = args.includes("--reset-counters");
const confirmArg = args.find((a) => a.startsWith("--confirm="))?.split("=")[1];
const keepExtra = new Set(
  (args.find((a) => a.startsWith("--keep="))?.split("=")[1] ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

const log = (...a) => console.log(...a);
const pad = (s, n) => String(s).padEnd(n);

const run = async () => {
  for (const k of keepExtra) {
    if (!WIPE[k]) throw new Error(`--keep=${k}: not a collection this script deletes`);
  }

  await mongoose.connect(env.MONGO_URI, { serverSelectionTimeoutMS: 15_000 });
  const db = mongoose.connection.db;
  const dbName = db.databaseName;
  const host = mongoose.connection.host;

  log(`\n${APPLY ? "APPLY" : "DRY RUN"} — reset store data`);
  log(`Database: ${dbName}  @  ${host}\n${"─".repeat(78)}`);

  if (APPLY && confirmArg !== dbName) {
    log(`\nRefusing to delete: pass --confirm=${dbName} to confirm this database.\n`);
    await mongoose.disconnect();
    process.exit(2);
  }

  const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name));
  const adminIds = existing.has("adminusers")
    ? (await db.collection("adminusers").find({}, { projection: { _id: 1 } }).toArray()).map((a) => a._id)
    : [];

  /** The filter for one collection: everything, except admin sessions. */
  const filterFor = (name) => (name === "refreshtokens" ? { userId: { $nin: adminIds } } : {});

  const plan = [];
  for (const [name, what] of Object.entries(WIPE)) {
    if (!existing.has(name)) continue;
    const kept = keepExtra.has(name);
    const count = await db.collection(name).countDocuments(filterFor(name));
    plan.push({ name, what, count, kept });
  }
  if (RESET_COUNTERS && existing.has(COUNTERS)) {
    plan.push({ name: COUNTERS, what: "number sequences", count: await db.collection(COUNTERS).countDocuments(), kept: false });
  }

  log("DELETE");
  for (const p of plan) {
    log(`  ${pad(p.name, 22)} ${pad(p.kept ? "kept (--keep)" : p.count, 14)} ${p.what}`);
  }
  log("\nKEEP");
  for (const [name, what] of Object.entries(KEEP)) {
    if (!existing.has(name)) continue;
    log(`  ${pad(name, 22)} ${pad(await db.collection(name).countDocuments(), 14)} ${what}`);
  }
  if (!RESET_COUNTERS && existing.has(COUNTERS)) {
    log(`  ${pad(COUNTERS, 22)} ${pad(await db.collection(COUNTERS).countDocuments(), 14)} number sequences (use --reset-counters to reset)`);
  }
  const known = new Set([...Object.keys(KEEP), ...Object.keys(WIPE), COUNTERS]);
  const unknown = [...existing].filter((n) => !known.has(n) && !n.startsWith("system."));
  if (unknown.length) {
    log("\nNOT TOUCHED (unknown to this script — review by hand)");
    for (const n of unknown) log(`  ${pad(n, 22)} ${await db.collection(n).countDocuments()}`);
  }

  const targets = plan.filter((p) => !p.kept && p.count > 0);
  const total = targets.reduce((s, p) => s + p.count, 0);
  log(`\n${total} document(s) in ${targets.length} collection(s) would be deleted.`);

  if (!APPLY) {
    log(`\nDry run only. To delete, run:\n  node scripts/reset-store-data.js --apply --confirm=${dbName}\n`);
    await mongoose.disconnect();
    return;
  }

  // ── Backup everything first; delete nothing unless every backup is complete.
  const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.join(backendRoot, "backups", `reset-${stamp}`);
  mkdirSync(dir, { recursive: true });
  log(`\nBacking up to ${dir}`);
  for (const p of targets) {
    const file = path.join(dir, `${p.name}.jsonl`);
    const out = createWriteStream(file, { encoding: "utf8" });
    let written = 0;
    for await (const doc of db.collection(p.name).find(filterFor(p.name))) {
      out.write(EJSON.stringify(doc, { relaxed: false }) + "\n");
      written += 1;
    }
    await new Promise((resolve, reject) => out.end((err) => (err ? reject(err) : resolve())));
    if (written !== p.count) {
      throw new Error(`Backup of ${p.name} wrote ${written} of ${p.count} documents — nothing deleted.`);
    }
    log(`  ✓ ${pad(p.name, 22)} ${written}`);
  }

  // ── Delete.
  log("\nDeleting");
  for (const p of targets) {
    const r = await db.collection(p.name).deleteMany(filterFor(p.name));
    log(`  ✓ ${pad(p.name, 22)} ${r.deletedCount}`);
  }

  const admins = existing.has("adminusers") ? await db.collection("adminusers").countDocuments() : 0;
  log(`\nDone. ${admins} admin account(s) kept. Backup: ${dir}\n`);
  await mongoose.disconnect();
};

run().catch(async (err) => {
  console.error("\nFAILED:", err.message);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
