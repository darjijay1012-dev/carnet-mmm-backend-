/**
 * Replace test/placeholder values left in the production store settings.
 *
 *   node scripts/fix-store-settings.js            # dry run (default)
 *   node scripts/fix-store-settings.js --apply    # write
 *
 * Why this exists: the model defaults only apply to a document that does not
 * exist yet, so a deployment that has been running keeps whatever was written
 * first. Production currently serves a store name left behind by an automated
 * test (TEST_Store_1782584774502) and placeholder contact details, which print
 * on invoices and in emails.
 *
 * Safety rules this script follows:
 *   - dry run unless --apply
 *   - writes a JSON backup of every document it touches to backups/<ts>/ first
 *   - only replaces a field whose CURRENT value is one of the known bad values
 *     below; anything the shop has deliberately set is left alone
 *   - targets two documents by exact id, never a broad filter
 *   - prints before/after for every field
 *
 * Idempotent: a second run finds nothing to do.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import env from "../src/config/env.js";

const APPLY = process.argv.includes("--apply");
const log = (...a) => console.log(...a);

/** The real values. Keep in step with the app's support_contact.dart. */
const REAL = {
  storeName: "Carnet MMM",
  phoneSpaced: "+91 96013 13952",
  phoneE164: "+919601313952",
  email: "husenistationery87@gmail.com",
};

/** Exact values we are willing to overwrite. Anything else is left alone. */
const BAD_PHONES = new Set([
  "+919876543210",
  "+91 98765 43210",
  "+91 98765 00000",
  "+919876500000",
  "+912672123456",
]);
const BAD_EMAILS = new Set(["support@carnetstore.in", "help@carnet.app"]);
const isBadStoreName = (v) => typeof v === "string" && /^TEST_Store_/i.test(v);

const plan = [];
const consider = (label, current, replacement, isBad) => {
  const bad = isBad(current);
  log(
    `  ${label.padEnd(28)} ${String(current ?? "(unset)").padEnd(30)} ${
      current === undefined
        ? "(unset — model default applies)"
        : bad
          ? `→ ${replacement}`
          : "← not a known placeholder, leaving alone"
    }`,
  );
  return bad;
};

const run = async () => {
  await mongoose.connect(env.MONGO_URI);
  const db = mongoose.connection.db;

  log(`\n${APPLY ? "APPLYING" : "DRY RUN"} — store settings cleanup\n${"─".repeat(72)}`);

  const settings = await db.collection("settings").findOne({ _id: "GLOBAL" });
  const appConfig = await db.collection("appconfigs").findOne({ key: "default" });

  log(`\nSettings (_id: GLOBAL)`);
  const g = settings?.general ?? {};
  const set = {};
  if (consider("general.storeName", g.storeName, REAL.storeName, isBadStoreName))
    set["general.storeName"] = REAL.storeName;
  if (
    consider("general.storePhone", g.storePhone, REAL.phoneSpaced, (v) =>
      BAD_PHONES.has(String(v ?? "").trim()),
    )
  )
    set["general.storePhone"] = REAL.phoneSpaced;
  if (
    consider("general.storeEmail", g.storeEmail, REAL.email, (v) =>
      BAD_EMAILS.has(String(v ?? "").trim()),
    )
  )
    set["general.storeEmail"] = REAL.email;

  log(`\nAppConfig (key: default)`);
  const appSet = {};
  if (
    consider("store.phone", appConfig?.store?.phone, REAL.phoneE164, (v) =>
      BAD_PHONES.has(String(v ?? "").trim()),
    )
  )
    appSet["store.phone"] = REAL.phoneE164;

  if (settings && Object.keys(set).length)
    plan.push({ collection: "settings", filter: { _id: "GLOBAL" }, set, doc: settings });
  if (appConfig && Object.keys(appSet).length)
    plan.push({
      collection: "appconfigs",
      filter: { key: "default" },
      set: appSet,
      doc: appConfig,
    });

  if (!plan.length) {
    log(`\n  Nothing to change — already clean.\n`);
    await mongoose.disconnect();
    return;
  }

  log(`\nplanned writes:`);
  for (const p of plan)
    for (const [k, v] of Object.entries(p.set))
      log(`  ${p.collection}.${k} = ${JSON.stringify(v)}`);

  if (!APPLY) {
    log(`\n  Dry run complete. Re-run with --apply to write these changes.\n`);
    await mongoose.disconnect();
    return;
  }

  // Back up the full before-state of every document we are about to touch.
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.resolve("backups", stamp);
  mkdirSync(dir, { recursive: true });
  for (const p of plan) {
    const file = path.join(dir, `${p.collection}.json`);
    writeFileSync(file, JSON.stringify(p.doc, null, 2));
    log(`  backup → ${file}`);
  }

  for (const p of plan) {
    await db.collection(p.collection).updateOne(p.filter, { $set: p.set });
  }

  log(`\nafter:`);
  const s2 = await db.collection("settings").findOne({ _id: "GLOBAL" });
  const a2 = await db.collection("appconfigs").findOne({ key: "default" });
  log(`  general.storeName   ${s2?.general?.storeName}`);
  log(`  general.storePhone  ${s2?.general?.storePhone}`);
  log(`  general.storeEmail  ${s2?.general?.storeEmail}`);
  log(`  store.phone         ${a2?.store?.phone}`);
  log(`\n  Done. Settings are cached for 30s, so allow a moment before checking.\n`);

  await mongoose.disconnect();
};

run().catch((err) => {
  console.error("\nfix-store-settings failed:", err.message);
  process.exit(1);
});
