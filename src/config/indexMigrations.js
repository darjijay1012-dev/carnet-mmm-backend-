import logger from "./logger.js";
import Order from "../modules/order/order.model.js";
import User from "../modules/user/user.model.js";
import Checkout from "../modules/order/checkout.model.js";

/**
 * Index repairs that must run against every database, including production.
 *
 * Production connects with `autoIndex: false` (config/database.js), so a
 * corrected index definition in a schema never reaches Atlas on its own, and a
 * bad index already there is never removed. This runs once per boot, is
 * idempotent, and only touches the indexes listed here.
 *
 * Why these two: both were `unique + sparse` on a field that defaults to
 * `null`. A sparse index skips documents that LACK the field but still indexes
 * an explicit null, so the second document holding null collided:
 *   - orders.invoice.number — every new order starts with a null invoice
 *     number, so checkout failed with "invoice.number already exists" as soon
 *     as two un-invoiced orders existed.
 *   - users.phone — the second account without a phone number collided.
 * Each is replaced by a partial index that covers real strings only.
 */
const REPAIRS = [
  {
    model: Order,
    legacyName: "invoice.number_1",
    key: { "invoice.number": 1 },
    options: {
      name: "invoice_number_unique",
      unique: true,
      partialFilterExpression: { "invoice.number": { $type: "string" } },
    },
  },
  {
    model: User,
    legacyName: "phone_1",
    key: { phone: 1 },
    options: {
      name: "phone_unique",
      unique: true,
      partialFilterExpression: { phone: { $type: "string" } },
    },
  },
];

const listIndexes = async (collection) => {
  try {
    return await collection.indexes();
  } catch (err) {
    // A collection that does not exist yet has no indexes to repair.
    if (err?.codeName === "NamespaceNotFound" || err?.code === 26) return [];
    throw err;
  }
};

export async function runIndexMigrations() {
  // A collection newer than most databases: its indexes (including the one that
  // clears out old checkouts) have to be created here for the same reason.
  await Checkout.createIndexes().catch((err) => logger.error({ err }, "Checkout indexes could not be created."));

  for (const { model, legacyName, key, options } of REPAIRS) {
    const { collection } = model;
    try {
      const existing = await listIndexes(collection);
      const legacy = existing.find((i) => i.name === legacyName);
      if (legacy && !legacy.partialFilterExpression) {
        await collection.dropIndex(legacyName);
        logger.info({ collection: collection.collectionName, index: legacyName }, "Dropped legacy sparse unique index.");
      }
      if (!existing.some((i) => i.name === options.name)) {
        await collection.createIndex(key, options);
        logger.info({ collection: collection.collectionName, index: options.name }, "Created partial unique index.");
      }
    } catch (err) {
      // Never block boot on an index repair: the API still serves reads, and the
      // log line says exactly which collection needs attention.
      logger.error({ err, collection: collection.collectionName, index: options.name }, "Index migration failed.");
    }
  }
}
