import test from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * A Test Mode order must never reach Shiprocket — not automatically on
 * placement/confirmation, and not from the admin's "Create shipment" button.
 * Both guards run before any settings read or network call, so no database or
 * Shiprocket account is needed here (and the real .env is never loaded).
 */
const backendRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
process.env.DOTENV_CONFIG_PATH = path.join(backendRoot, ".env.does-not-exist");
process.env.MONGO_URI = "mongodb://127.0.0.1:1/never-connected";
process.env.NODE_ENV = "test";
process.env.LOG_LEVEL = "silent";

const { autoShip, shipOrder } = await import("./shipping.service.js");

const testOrder = { _id: "ord_t", isTest: true, status: "placed", payment: { method: "cod", status: "pending" } };

test("shipOrder refuses a Test Mode order", async () => {
  await assert.rejects(shipOrder(testOrder), { code: "TEST_ORDER_NOT_SHIPPABLE" });
});

test("autoShip skips a Test Mode order without touching settings or Shiprocket", async () => {
  const started = Date.now();
  assert.equal(await autoShip(testOrder, "placed"), undefined);
  // A settings read with no database would stall for Mongoose's buffer timeout.
  assert.ok(Date.now() - started < 1000, "returned before any I/O");
});
