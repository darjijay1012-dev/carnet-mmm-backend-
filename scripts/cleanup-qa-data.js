/**
 * Remove the records created by the pre-Play QA pass.
 *
 *   node scripts/cleanup-qa-data.js            # dry run (default)
 *   node scripts/cleanup-qa-data.js --apply    # delete
 *
 * Only the exact ids listed in TARGETS are touched — never a filter like
 * "everything starting with QA-". Every document is backed up to
 * backups/<ts>/ before deletion so it can be restored by hand.
 *
 * Pre-existing TEST_CN-0000xx orders are reported but NOT deleted: they predate
 * this QA pass and may be someone else's fixtures.
 *
 * Idempotent: a second run finds nothing.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import mongoose from "mongoose";
import env from "../src/config/env.js";

const APPLY = process.argv.includes("--apply");
const log = (...a) => console.log(...a);

const TARGETS = {
  /** Order placed and paid during the QA pass (Razorpay TEST mode). */
  orderNumbers: ["CN-455945"],
  /** Support tickets raised during the QA pass, plus their message threads. */
  ticketIds: [
    "tk_01M5AB6W85F8V77YX1NJTWE5MP",
    "tk_01M5AB3XVG3ZK1BQBFKYC43BQ7",
    "tk_01M5A850GJK2X7EPG3NXFSYF59",
  ],
};

const run = async () => {
  await mongoose.connect(env.MONGO_URI);
  const db = mongoose.connection.db;

  log(`\n${APPLY ? "APPLYING" : "DRY RUN"} — QA data cleanup\n${"─".repeat(72)}`);

  const found = { orders: [], tickets: [], messages: [] };

  log(`\nOrders (by exact orderNumber)`);
  for (const num of TARGETS.orderNumbers) {
    const doc = await db.collection("orders").findOne({ orderNumber: num });
    if (!doc) {
      log(`  ${num.padEnd(18)} not found (already removed)`);
      continue;
    }
    log(
      `  ${num.padEnd(18)} status=${doc.status} total=${doc.total} payment=${doc.payment?.status}`,
    );
    found.orders.push(doc);
  }

  log(`\nSupport tickets (by exact _id)`);
  for (const id of TARGETS.ticketIds) {
    const doc = await db.collection("supporttickets").findOne({ _id: id });
    if (!doc) {
      log(`  ${id} not found (already removed)`);
      continue;
    }
    const msgs = await db
      .collection("supportmessages")
      .find({ ticketId: id })
      .toArray();
    log(`  ${id}  "${doc.subject}"  status=${doc.status}  messages=${msgs.length}`);
    found.tickets.push(doc);
    found.messages.push(...msgs);
  }

  // Report-only: never deleted by this script.
  const preexisting = await db
    .collection("orders")
    .find({ orderNumber: { $regex: "^TEST_CN-" } }, { projection: { orderNumber: 1, status: 1, total: 1, placedAt: 1 } })
    .toArray();
  log(`\nPre-existing TEST_CN-* orders (reported, NOT deleted): ${preexisting.length}`);
  for (const o of preexisting)
    log(`  ${o.orderNumber.padEnd(18)} status=${o.status} total=${o.total}`);

  const total =
    found.orders.length + found.tickets.length + found.messages.length;
  if (!total) {
    log(`\n  Nothing to delete — already clean.\n`);
    await mongoose.disconnect();
    return;
  }

  log(
    `\nplanned deletions: ${found.orders.length} order(s), ${found.tickets.length} ticket(s), ${found.messages.length} message(s)`,
  );

  if (!APPLY) {
    log(`\n  Dry run complete. Re-run with --apply to delete these.\n`);
    await mongoose.disconnect();
    return;
  }

  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dir = path.resolve("backups", stamp);
  mkdirSync(dir, { recursive: true });
  const dump = (name, rows) => {
    if (!rows.length) return;
    const file = path.join(dir, `${name}.json`);
    writeFileSync(file, JSON.stringify(rows, null, 2));
    log(`  backup → ${file}`);
  };
  dump("orders", found.orders);
  dump("supporttickets", found.tickets);
  dump("supportmessages", found.messages);

  for (const o of found.orders)
    await db.collection("orders").deleteOne({ _id: o._id });
  for (const t of found.tickets) {
    await db.collection("supportmessages").deleteMany({ ticketId: t._id });
    await db.collection("supporttickets").deleteOne({ _id: t._id });
  }

  log(`\n  Deleted. Dashboard counts recompute on next request.\n`);
  await mongoose.disconnect();
};

run().catch((err) => {
  console.error("\ncleanup-qa-data failed:", err.message);
  process.exit(1);
});
