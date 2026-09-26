/**
 * Migrate the users collection from phone-based to email-based identity.
 *
 *   node scripts/migrate-email-auth.js           # dry run — reports, changes nothing
 *   node scripts/migrate-email-auth.js --apply   # commit the changes
 *
 * What changes:
 *   users.email  optional+sparse  →  REQUIRED + UNIQUE   (the login identity)
 *   users.phone  required+unique  →  optional + sparse-unique (a contact detail)
 *   + emailVerified backfilled to false
 *   + the otpattempts collection (phone OTP lockouts) is dropped
 *
 * Idempotent: safe to re-run.
 *
 * This script will NOT invent an email for a user who has none. Those accounts
 * cannot authenticate after the migration, and picking a placeholder for a real
 * customer is a decision for the store owner, not for a script — so it reports
 * them and stops.
 */
import mongoose from "mongoose";
import env from "../src/config/env.js";

const APPLY = process.argv.includes("--apply");
const log = (...a) => console.log(...a);

const run = async () => {
  await mongoose.connect(env.MONGO_URI);
  const db = mongoose.connection.db;
  const users = db.collection("users");

  log(`\n${APPLY ? "APPLYING" : "DRY RUN"} — email-auth migration\n${"─".repeat(52)}`);

  const total = await users.countDocuments();
  const noEmail = await users.countDocuments({ $or: [{ email: null }, { email: { $exists: false } }, { email: "" }] });
  log(`users total:            ${total}`);
  log(`users without an email: ${noEmail}`);

  if (noEmail > 0) {
    const sample = await users
      .find({ $or: [{ email: null }, { email: { $exists: false } }, { email: "" }] })
      .project({ _id: 1, phone: 1, name: 1 })
      .limit(10)
      .toArray();
    log(`\n  ⚠  These accounts have no email and CANNOT LOG IN after this migration.`);
    log(`     Sample (up to 10):`);
    for (const u of sample) log(`       ${u._id}  ${u.phone ?? "—"}  ${u.name ?? "—"}`);
    log(`
     Decide before continuing. Options:
       a) delete them (no orders attached?) — check first
       b) contact them and collect an email
       c) accept the lockout for these accounts
     Re-run with --apply --force-orphans once you've decided to proceed anyway.`);
    if (!process.argv.includes("--force-orphans")) {
      log(`\n  Stopping. No changes made.\n`);
      await mongoose.disconnect();
      process.exit(1);
    }
  }

  // Duplicate emails would break the new unique index. Report before touching it.
  const dupes = await users
    .aggregate([
      { $match: { email: { $nin: [null, ""] } } },
      { $group: { _id: { $toLower: "$email" }, n: { $sum: 1 }, ids: { $push: "$_id" } } },
      { $match: { n: { $gt: 1 } } },
    ])
    .toArray();
  if (dupes.length) {
    log(`\n  ⚠  ${dupes.length} email(s) are used by more than one account:`);
    for (const d of dupes.slice(0, 10)) log(`       ${d._id} → ${d.ids.join(", ")}`);
    log(`     Merge or delete the duplicates first — the unique index will not build.\n`);
    await mongoose.disconnect();
    process.exit(1);
  }

  if (!APPLY) {
    log(`\n  Dry run complete. Re-run with --apply to make these changes.\n`);
    await mongoose.disconnect();
    return;
  }

  // 1. Normalise emails to lowercase so the case-sensitive unique index behaves.
  const lowered = await users.updateMany({ email: { $type: "string" } }, [
    { $set: { email: { $toLower: "$email" } } },
  ]);
  log(`\n  normalised emails to lowercase: ${lowered.modifiedCount}`);

  // 2. Backfill emailVerified. Existing accounts predate email verification, so
  //    they start unverified — their first login will verify and set it true.
  const verified = await users.updateMany(
    { emailVerified: { $exists: false } },
    { $set: { emailVerified: false } },
  );
  log(`  backfilled emailVerified:       ${verified.modifiedCount}`);

  // 3. Rebuild indexes. The old phone index is unique+non-sparse, which would
  //    reject a second user with phone: null once phone becomes optional.
  const existing = await users.indexes();
  const drop = async (name) => {
    if (existing.some((i) => i.name === name)) {
      await users.dropIndex(name);
      log(`  dropped index:                  ${name}`);
    }
  };
  await drop("phone_1");
  await drop("email_1");

  await users.createIndex({ email: 1 }, { unique: true, name: "email_1" });
  log(`  created index:                  email_1 (unique)`);
  await users.createIndex({ phone: 1 }, { unique: true, sparse: true, name: "phone_1" });
  log(`  created index:                  phone_1 (unique, sparse)`);

  // 4. Drop the phone-OTP lockout collection — nothing reads it any more.
  const cols = await db.listCollections({ name: "otpattempts" }).toArray();
  if (cols.length) {
    await db.dropCollection("otpattempts");
    log(`  dropped collection:             otpattempts`);
  }

  log(`\n  Done.\n`);
  await mongoose.disconnect();
};

run().catch((err) => {
  console.error("\nMigration failed:", err.message);
  process.exit(1);
});
