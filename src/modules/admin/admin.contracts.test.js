import { test, describe } from "node:test";
import assert from "node:assert/strict";

/**
 * Request shapes the admin panel sends, checked against the schemas that
 * validate them. Each case here was a 400 (or silently ignored filter) before:
 * the panel and the API disagreed on a field's type, name or spelling.
 */

const zones = await import("./zones/zones.validation.js");
const payments = await import("./payments/payments.validation.js");
const categories = await import("./categories/categories.validation.js");
const banners = await import("./banners/banners.validation.js");
const reviews = await import("./reviews/reviews.validation.js");
const inventory = await import("./inventory/inventory.validation.js");
const orders = await import("./orders/orders.validation.js");
const { resolveWindow } = await import("./analytics/analytics.service.js");
const { shopDayKey, startOfShopDay } = await import("../../utils/shopDay.js");

const messages = (result) => result.error.issues.map((i) => i.message);

describe("delivery zones", () => {
  const base = { letter: "a", name: "Godhra City", charge: 30 };

  test("delivery time as text is kept as typed", () => {
    const z = zones.createSchema.parse({ ...base, deliveryDays: "1-2 days" });
    assert.equal(z.deliveryDays, "1-2 days");
  });

  test("delivery time as a number (what the panel used to send) is accepted", () => {
    assert.equal(zones.createSchema.parse({ ...base, deliveryDays: 2 }).deliveryDays, "2 days");
    assert.equal(zones.createSchema.parse({ ...base, deliveryDays: 1 }).deliveryDays, "1 day");
    assert.equal(zones.createSchema.parse({ ...base, deliveryDays: 0 }).deliveryDays, "Same day");
  });

  test("free-delivery threshold can be cleared, set, or made always free", () => {
    assert.equal(zones.updateSchema.parse({ freeAbove: null }).freeAbove, null);
    assert.equal(zones.updateSchema.parse({ freeAbove: 499 }).freeAbove, 499);
    assert.equal(zones.updateSchema.parse({ freeAbove: "Always Free" }).freeAbove, "Always Free");
  });

  test("a partial update doesn't reset fields to their defaults", () => {
    assert.deepEqual(zones.updateSchema.parse({ active: false }), { active: false });
  });

  test("errors say what is wrong in plain words", () => {
    const r = zones.createSchema.safeParse({ ...base, charge: -5, pincodes: ["38900"] });
    assert.equal(r.success, false);
    assert.ok(messages(r).includes("Delivery charge can't be negative"));
    assert.ok(messages(r).includes("Pincode must be 6 digits"));
  });
});

describe("payments filters", () => {
  test("method and status match whatever case the panel sends", () => {
    for (const [sent, expected] of [
      ["UPI", "UPI"],
      ["upi", "UPI"],
      ["Upi", "UPI"],
      ["Cod", "COD"],
      ["netbanking", "Netbanking"],
      ["pay_later", "Pay Later"],
      ["Pay Later", "Pay Later"],
    ]) {
      assert.equal(payments.listSchema.parse({ method: sent }).method, expected, sent);
    }
    assert.equal(payments.listSchema.parse({ status: "captured" }).status, "Captured");
    assert.equal(payments.listSchema.parse({ status: "" }).status, undefined);
  });

  test("an unknown method is still rejected", () => {
    assert.equal(payments.listSchema.safeParse({ method: "bitcoin" }).success, false);
  });

  test("search and dates pass through to the service", () => {
    const q = payments.listSchema.parse({ search: " pay_123 ", dateFrom: "2026-03-01", dateTo: "2026-03-31" });
    assert.equal(q.search, "pay_123");
    assert.equal(q.dateTo, "2026-03-31");
  });
});

describe("reorder", () => {
  test("categories accept { order } and the older { ids }", () => {
    assert.deepEqual(categories.reorderSchema.parse({ order: ["c1", "c2"] }), { order: ["c1", "c2"] });
    assert.deepEqual(categories.reorderSchema.parse({ ids: ["c2", "c1"] }), { order: ["c2", "c1"] });
    assert.equal(categories.reorderSchema.safeParse({}).success, false);
  });

  test("banners accept { order } and the older { ids }", () => {
    assert.deepEqual(banners.reorderSchema.parse({ ids: ["b1"] }), { order: ["b1"] });
    assert.deepEqual(banners.reorderSchema.parse({ order: ["b2"] }), { order: ["b2"] });
  });
});

describe("reviews", () => {
  test("reject and flag work without a typed reason", () => {
    assert.equal(reviews.rejectSchema.parse({}).reason, "Rejected by admin");
    assert.equal(reviews.flagSchema.parse({}).reason, "Flagged by admin");
    assert.equal(reviews.rejectSchema.parse({ reason: "Spam" }).reason, "Spam");
  });
});

describe("inventory and orders", () => {
  test("inventory list accepts the Draft status filter", () => {
    assert.equal(inventory.listSchema.parse({ status: "Draft" }).status, "Draft");
  });

  test("inventory stock errors are readable", () => {
    const r = inventory.setStockSchema.safeParse({ stock: 2.5 });
    assert.deepEqual(messages(r), ["Stock must be a whole number"]);
  });

  test("order export keeps the search box value", () => {
    assert.equal(orders.exportSchema.parse({ search: "CMM-10" }).search, "CMM-10");
  });
});

describe("analytics date window", () => {
  const DAY = 24 * 60 * 60 * 1000;

  test("presets cover that many whole days, ending today", () => {
    for (const [q, days] of [
      [{ range: "7d" }, 7],
      [{ range: "30d" }, 30],
      [{ period: "90D" }, 90],
      [{}, 30],
    ]) {
      const w = resolveWindow(q);
      assert.equal(w.days, days, JSON.stringify(q));
      assert.equal(shopDayKey(w.end), shopDayKey(new Date()));
      assert.equal(w.start.getTime(), startOfShopDay(days - 1).getTime());
    }
  });

  test("a custom range is used as picked, even if picked backwards", () => {
    const w = resolveWindow({ range: "custom", from: "2026-03-01", to: "2026-03-10" });
    assert.equal(w.days, 10);
    const back = resolveWindow({ range: "custom", from: "2026-03-10", to: "2026-03-01" });
    assert.equal(back.days, 10);
    assert.equal(back.start.getTime(), w.start.getTime());
  });

  test("the comparison window is the same length, just before", () => {
    const w = resolveWindow({ from: "2026-03-01", to: "2026-03-10" });
    assert.equal(w.prevEnd.getTime(), w.start.getTime() - 1);
    assert.equal(Math.round((w.prevEnd.getTime() + 1 - w.prevStart.getTime()) / DAY), 10);
  });

  test("year to date starts on 1 January", () => {
    const w = resolveWindow({ range: "ytd" });
    assert.equal(shopDayKey(w.start), `${shopDayKey(new Date()).slice(0, 4)}-01-01`);
  });
});
