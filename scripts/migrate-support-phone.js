/**
 * Replace the placeholder support numbers in stored documents.
 *
 *   node scripts/migrate-support-phone.js           # dry run
 *   node scripts/migrate-support-phone.js --apply
 *
 * The real number was added to the model defaults, but a default only applies
 * to a document that does not exist yet:
 *   AppConfig.store.phone      → set once, when GET /v1/config first ran
 *   Settings.general.storePhone → set when the admin panel first saved
 * so a deployment that has been running already still serves and prints the old
 * placeholder. This rewrites those two fields.
 *
 * Only rewrites a KNOWN placeholder. A number the shop has deliberately set to
 * something else is left alone — pass --force to overwrite it anyway.
 *
 * Idempotent.
 */
import mongoose from "mongoose";
import env from "../src/config/env.js";

const APPLY = process.argv.includes("--apply");
const FORCE = process.argv.includes("--force");
const log = (...a) => console.log(...a);

const REAL_E164 = "+919601313952";
const REAL_SPACED = "+91 96013 13952";

/** Every placeholder these fields have carried, normalised (digits only). */
const PLACEHOLDERS = new Set([
  "919876543210", // +919876543210  — the app/appConfig default
  "9876543210",
  "912672123456", // +912672123456  — support.controller's old landline
  "919876500000", // +91 98765 00000 — the invoice storePhone
  "9876500000",
]);

const digits = (v) => String(v ?? "").replace(/[^0-9]/g, "");
const isPlaceholder = (v) => PLACEHOLDERS.has(digits(v));

const run = async () => {
  await mongoose.connect(env.MONGO_URI);
  const db = mongoose.connection.db;

  log(`\n${APPLY ? "APPLYING" : "DRY RUN"} — support phone${FORCE ? " (FORCE)" : ""}\n${"─".repeat(52)}`);

  const appConfig = await db.collection("appconfigs").findOne({ key: "default" });
  const settings = await db.collection("settings").findOne({ _id: "GLOBAL" });

  const current = {
    "AppConfig.store.phone": appConfig?.store?.phone,
    "Settings.general.storePhone": settings?.general?.storePhone,
  };

  log(`current values:`);
  for (const [k, v] of Object.entries(current)) {
    const state = v === undefined
      ? "(unset — the new default already applies)"
      : isPlaceholder(v)
        ? "← placeholder, will be replaced"
        : "← not a known placeholder";
    log(`  ${k.padEnd(28)} ${String(v ?? "(unset)").padEnd(18)} ${state}`);
  }

  const shouldWrite = (v) => v !== undefined && (FORCE || isPlaceholder(v));

  const planned = [];
  if (shouldWrite(current["AppConfig.store.phone"])) {
    planned.push(["appconfigs", { key: "default" }, "store.phone", REAL_E164]);
  }
  if (shouldWrite(current["Settings.general.storePhone"])) {
    planned.push(["settings", { _id: "GLOBAL" }, "general.storePhone", REAL_SPACED]);
  }

  if (!planned.length) {
    log(`\n  Nothing to change.`);
    if (!FORCE && Object.values(current).some((v) => v !== undefined && !isPlaceholder(v))) {
      log(`  A value above is not a known placeholder. Re-run with --force to overwrite it.`);
    }
    log("");
    await mongoose.disconnect();
    return;
  }

  log(`\nplanned changes:`);
  for (const [, , field, value] of planned) log(`  set   ${field} = ${JSON.stringify(value)}`);

  if (!APPLY) {
    log(`\n  Dry run complete. Re-run with --apply to write these changes.\n`);
    await mongoose.disconnect();
    return;
  }

  for (const [collection, filter, field, value] of planned) {
    await db.collection(collection).updateOne(filter, { $set: { [field]: value } });
  }

  log(`\n  Done. GET /v1/config now serves the real number, and it prints on new invoices.`);
  log(`  Settings are cached for 30s, so allow a moment before checking.\n`);

  await mongoose.disconnect();
};

run().catch((err) => {
  console.error("\nMigration failed:", err.message);
  process.exit(1);
});
