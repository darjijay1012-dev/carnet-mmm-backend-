/**
 * Consolidate payment configuration onto Settings.payments.mode.
 *
 *   node scripts/migrate-payment-settings.js           # dry run
 *   node scripts/migrate-payment-settings.js --apply
 *
 * Before this, two stores each claimed to own the COD rules:
 *   Settings.payments.codEnabled / codMaxOrder   ← what the admin panel wrote
 *   AppConfig.limits.codLimit                    ← what the mobile app read
 * They were never synced, so nothing the store owner toggled reached checkout.
 *
 * This maps the old fields onto the new single source of truth:
 *   codEnabled: true   → mode: "both"
 *   codEnabled: false  → mode: "prepaid_only"
 *   codMaxOrder unset  → AppConfig.limits.codLimit (whatever the app was using)
 * and removes the now-derived codEnabled key.
 *
 * Idempotent.
 */
import mongoose from "mongoose";
import env from "../src/config/env.js";

const APPLY = process.argv.includes("--apply");
const log = (...a) => console.log(...a);

const run = async () => {
  await mongoose.connect(env.MONGO_URI);
  const db = mongoose.connection.db;

  log(`\n${APPLY ? "APPLYING" : "DRY RUN"} — payment settings consolidation\n${"─".repeat(52)}`);

  const settings = await db.collection("settings").findOne({ _id: "GLOBAL" });
  const appConfig = await db.collection("appconfigs").findOne({ key: "default" });

  const payments = settings?.payments ?? {};
  const legacyCodLimit = appConfig?.limits?.codLimit ?? null;

  log(`current Settings.payments:`);
  log(`  mode:        ${payments.mode ?? "(unset)"}`);
  log(`  codEnabled:  ${payments.codEnabled ?? "(unset)"}   ← legacy, being removed`);
  log(`  codMinOrder: ${payments.codMinOrder ?? "(unset)"}`);
  log(`  codMaxOrder: ${payments.codMaxOrder ?? "(unset)"}`);
  log(`AppConfig.limits.codLimit: ${legacyCodLimit ?? "(unset)"}   ← what the app actually used`);

  const set = {};
  const unset = {};

  if (!payments.mode) {
    // Absent codEnabled means it was never turned off — default to accepting both.
    set["payments.mode"] = payments.codEnabled === false ? "prepaid_only" : "both";
  }
  if (payments.codMaxOrder === undefined && legacyCodLimit !== null) {
    set["payments.codMaxOrder"] = legacyCodLimit;
  }
  if (payments.codMinOrder === undefined) set["payments.codMinOrder"] = 0;
  if (payments.codEnabled !== undefined) unset["payments.codEnabled"] = "";

  if (!Object.keys(set).length && !Object.keys(unset).length) {
    log(`\n  Already consolidated. Nothing to do.\n`);
    await mongoose.disconnect();
    return;
  }

  log(`\nplanned changes:`);
  for (const [k, v] of Object.entries(set)) log(`  set   ${k} = ${JSON.stringify(v)}`);
  for (const k of Object.keys(unset)) log(`  unset ${k}`);

  if (!APPLY) {
    log(`\n  Dry run complete. Re-run with --apply to write these changes.\n`);
    await mongoose.disconnect();
    return;
  }

  const update = {};
  if (Object.keys(set).length) update.$set = set;
  if (Object.keys(unset).length) update.$unset = unset;

  await db.collection("settings").updateOne({ _id: "GLOBAL" }, update, { upsert: true });
  log(`\n  Done. GET /v1/config now serves these values under "payments".\n`);

  await mongoose.disconnect();
};

run().catch((err) => {
  console.error("\nMigration failed:", err.message);
  process.exit(1);
});
