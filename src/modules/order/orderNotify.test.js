import { test, describe, beforeEach, mock } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

/**
 * Customer-facing copy for every order / return / refund message (push + feed
 * + email). The rule that matters most: a Razorpay refund that is "processed"
 * has been SENT to the bank — no message may say it was received or credited.
 *
 * No database or network: the real .env is never loaded; notification
 * delivery, mail and the user lookup are mocked.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, "..", "..");
process.env.DOTENV_CONFIG_PATH = path.join(src, "..", ".env.does-not-exist");
Object.assign(process.env, {
  NODE_ENV: "test",
  LOG_LEVEL: "silent",
  MONGO_URI: "mongodb://127.0.0.1:1/never-connected",
});

const pushes = [];
const mails = [];
const exportNames = (rel) =>
  [...readFileSync(path.join(src, rel), "utf8").matchAll(/^export (?:async )?(?:const|function|let|class) (\w+)/gm)].map(
    (m) => m[1],
  );
const mockModule = (rel, overrides = {}) => {
  const named = Object.fromEntries(exportNames(rel).map((n) => [n, async () => null]));
  Object.assign(named, overrides);
  mock.module(pathToFileURL(path.join(src, rel)).href, { namedExports: named, defaultExport: named });
};
mockModule("modules/notification/notification.service.js", { enqueue: async (n) => pushes.push(n) });
mockModule("services/mail.service.js", { sendMail: async (m) => mails.push(m) });
mockModule("modules/order/tax.summary.js", { gstSummarySafe: async () => ({ amount: 0, rate: null }) });

const { default: User } = await import("../user/user.model.js");
const notify = await import("./orderNotify.js");
const view = await import("./refundView.js");

const lean = (v) => ({ select() { return this; }, lean: async () => v });
User.findById = () => lean({ _id: "usr_1", email: "asha@example.test", name: "Asha" });

const order = (over = {}) => ({
  _id: "ord_1",
  orderNumber: "CN-624350",
  userId: "usr_1",
  status: "placed",
  total: 10,
  items: [{ name: "Test Product ₹10", qty: 1, unitPrice: 10, lineTotal: 10 }],
  address: { name: "Asha Patel" },
  payment: { method: "online", status: "paid" },
  ...over,
});
const flush = () => new Promise((r) => setTimeout(r, 10));
const NEVER = /credited|has been refunded|received your refund|money (is|has) (been )?received/i;

beforeEach(() => {
  pushes.length = 0;
  mails.length = 0;
});

describe("refundView", () => {
  test("labels follow the contract wording", () => {
    assert.equal(view.refundLabel({ status: "pending", method: "razorpay" }), "Refund initiated");
    assert.equal(
      view.refundLabel({ status: "processed", method: "razorpay" }),
      "Refund processed by Razorpay — reaches your bank in 5–7 working days",
    );
    assert.equal(view.refundLabel({ status: "failed", method: "razorpay" }), "Refund delayed — our team is on it");
    assert.ok(!NEVER.test(view.refundLabel({ status: "processed", method: "manual" })));
  });

  test("customer view maps statuses and bank reference", () => {
    const at = new Date();
    const v = view.customerRefundView({
      status: "processed", method: "razorpay", amount: 10, createdAt: at, processedAt: at, expectedBy: at,
      bankReference: "633315837766",
    });
    assert.deepEqual(
      { status: v.status, amount: v.amount, bankReference: v.bankReference },
      { status: "processed", amount: 10, bankReference: "633315837766" },
    );
    assert.equal(view.customerRefundView(null), null);
    assert.equal(view.customerRefundView({ status: "pending", method: "manual", reference: "UTR9" }).bankReference, "UTR9");
    assert.equal(view.bankReferenceFromRazorpay({ acquirer_data: { arn: "ARN1" } }), "ARN1");
    assert.equal(view.bankReferenceFromRazorpay({ acquirer_data: {} }), null);
  });

  test("working days skip weekends; amounts are formatted for India", () => {
    const fri = new Date("2026-11-27T10:00:00+05:30");
    assert.equal(view.addWorkingDays(fri, 1).getDay(), 1, "Friday + 1 working day = Monday");
    assert.equal(view.inr(10), "₹10");
    assert.equal(view.inr(1288.5), "₹1,288.50");
  });
});

describe("order status messages", () => {
  test("COD order placed: names the order and the cash amount", async () => {
    await notify.notifyOrderPlaced(order({ payment: { method: "cod", status: "pending" } }));
    assert.equal(pushes[0].type, "order_placed");
    assert.equal(pushes[0].title, "Order #CN-624350 placed");
    assert.ok(pushes[0].body.includes("₹10"));
    await notify.notifyOrderPlaced(order()); // online orders are announced by the payment
    assert.equal(pushes.length, 1);
  });

  test("every status has an order-numbered title and a deep link", async () => {
    for (const status of ["confirmed", "packed", "dispatched", "out_for_delivery", "delivered", "cancelled"]) {
      pushes.length = 0;
      // eslint-disable-next-line no-await-in-loop
      await notify.notifyOrderStatus(order({ status, awb: "AWB1" }), { previousStatus: "placed" });
      assert.equal(pushes.length, 1, status);
      assert.ok(pushes[0].title.includes("#CN-624350"), status);
      assert.ok(pushes[0].deepLink.includes("ord_1"), status);
      assert.ok(pushes[0].body.length > 20, status);
    }
  });

  test("same status again is silent", async () => {
    await notify.notifyOrderStatus(order({ status: "packed" }), { previousStatus: "packed" });
    assert.equal(pushes.length, 0);
  });

  test("cancelled + paid online → refund initiated (push and email); unpaid → no refund promise", async () => {
    await notify.notifyOrderStatus(order({ status: "cancelled" }), { previousStatus: "placed" });
    assert.ok(pushes[0].body.includes("refund of ₹10 has been initiated"), pushes[0].body);
    assert.ok(!NEVER.test(pushes[0].body));
    await flush();
    assert.ok(mails[0].text.includes("initiated"));

    pushes.length = 0;
    await notify.notifyOrderStatus(order({ status: "cancelled", payment: { method: "cod", status: "pending" } }), {
      previousStatus: "placed",
    });
    assert.ok(!/refund/i.test(pushes[0].body), pushes[0].body);
  });

  test("an instant refund already flipped to 'refunded' still reads as a refund, not 'nothing charged'", async () => {
    await notify.notifyOrderStatus(order({ status: "cancelled", payment: { method: "online", status: "refunded" } }), {
      previousStatus: "placed",
    });
    assert.ok(pushes[0].body.includes("refund"));
    await flush();
    assert.ok(!mails[0].text.includes("Nothing has been charged"));
  });

  test("out for delivery asks a COD customer to keep the exact amount ready", async () => {
    await notify.notifyOrderStatus(order({ status: "out_for_delivery", total: 1288.5, payment: { method: "cod", status: "pending" } }));
    assert.ok(pushes[0].body.includes("₹1,288.50"));
  });
});

describe("refund messages", () => {
  const ret = { _id: "ret_1", userId: "usr_1", status: "refunded" };

  test("return refund processed by Razorpay: 5–7 working days, bank reference, never 'credited'", async () => {
    await notify.notifyReturnStatus(ret, order(), { amount: 10, method: "razorpay", bankReference: "633315837766" });
    const p = pushes[0];
    assert.equal(p.type, "refund_processed");
    assert.equal(p.title, "Refund processed for #CN-624350");
    assert.ok(p.body.includes("processed by Razorpay"), p.body);
    assert.ok(p.body.includes("5–7 working days"));
    assert.ok(p.body.includes("633315837766"));
    assert.ok(!NEVER.test(p.body), p.body);
    await flush();
    assert.equal(mails.length, 1);
    assert.ok(!NEVER.test(mails[0].text), mails[0].text);
  });

  test("refund initiated for a return", async () => {
    await notify.notifyReturnStatus({ ...ret, status: "received" }, order(), { amount: 10, method: "razorpay" });
    assert.equal(pushes[0].title, "Refund initiated for #CN-624350");
    assert.ok(pushes[0].body.includes("₹10"));
  });

  test("manual (COD) refund: sent to bank account, no Razorpay claim", async () => {
    await notify.notifyReturnStatus(ret, order({ payment: { method: "cod", status: "paid" } }), {
      amount: 300, method: "manual", bankReference: "UTR123",
    });
    assert.ok(pushes[0].body.includes("sent to your bank account"));
    assert.ok(!pushes[0].body.includes("Razorpay"));
  });

  test("cancellation refund processed / failed (no return attached)", async () => {
    const refund = { _id: "rfd_1", amount: 10, method: "razorpay", status: "processed", bankReference: "RRN1" };
    await notify.notifyRefundUpdate(order(), refund, "processed");
    assert.equal(pushes[0].type, "refund_processed");
    assert.ok(pushes[0].body.includes("processed by Razorpay") && pushes[0].body.includes("RRN1"));
    await flush();
    assert.equal(mails.length, 1);

    await notify.notifyRefundUpdate(order(), { ...refund, status: "failed" }, "failed");
    assert.equal(pushes[1].type, "refund_delayed");
    assert.equal(pushes[1].title, "Refund delayed for #CN-624350");
    assert.ok(pushes[1].body.includes("our team is on it"));
  });

  test("refund_delayed is a registered notification type", async () => {
    const { NOTIFICATION_TYPES } = await import("../notification/notification.model.js");
    assert.ok(NOTIFICATION_TYPES.includes("refund_delayed"));
    assert.ok(NOTIFICATION_TYPES.includes("order_placed"));
  });
});
