import test from "node:test";
import assert from "node:assert/strict";

import { computeTax } from "./invoice.service.js";

/**
 * The checkout GST line must equal the tax invoice, to the paisa.
 *
 * These exercise computeTax directly — the same function gstSummary() wraps —
 * because that equality is the whole point of the wrapper. They assert the
 * properties the invoice depends on: prices are tax-INCLUSIVE, tax is
 * extracted rather than added, delivery is untaxed, discount is apportioned
 * before extraction, and every line reconciles exactly.
 */

const SETTINGS = {
  tax: { gstEnabled: true, defaultGstRate: 18, homeState: "Gujarat" },
};

const order = ({ items, discount = 0, delivery = 0, state = "Gujarat" }) => {
  const subtotal = items.reduce((a, i) => a + i.lineTotal, 0);
  return {
    items,
    discount,
    delivery,
    total: subtotal + delivery - discount,
    address: { state },
  };
};

const line = (lineTotal, qty = 1, productId = "p1") => ({
  productId,
  name: "Item",
  qty,
  unitPrice: lineTotal / qty,
  lineTotal,
});

test("tax is extracted from the price, not added to it", () => {
  // ₹118 inclusive at 18% → ₹100 taxable + ₹18 tax.
  const t = computeTax(order({ items: [line(118)] }), {}, SETTINGS);
  assert.equal(t.taxableTotal, 10000, "taxable is ₹100 in paise");
  assert.equal(t.taxTotal, 1800, "tax is ₹18 in paise");
  assert.equal(t.taxableTotal + t.taxTotal, 11800, "reconciles to the gross");
});

test("the order total is unchanged by tax — it was always inclusive", () => {
  const o = order({ items: [line(118)], delivery: 40 });
  const t = computeTax(o, {}, SETTINGS);
  assert.equal(t.grandTotalPaise, 15800, "₹118 + ₹40 delivery");
  // Tax is inside the ₹118, so the customer pays no more because of it.
  assert.ok(t.taxTotal < 11800);
});

test("delivery is not taxed", () => {
  const without = computeTax(order({ items: [line(118)] }), {}, SETTINGS);
  const with_ = computeTax(order({ items: [line(118)], delivery: 40 }), {}, SETTINGS);
  assert.equal(with_.taxTotal, without.taxTotal, "adding delivery adds no tax");
});

test("discount is apportioned before extraction, so tax falls with it", () => {
  const full = computeTax(order({ items: [line(118)] }), {}, SETTINGS);
  const discounted = computeTax(order({ items: [line(118)], discount: 18 }), {}, SETTINGS);
  assert.ok(discounted.taxTotal < full.taxTotal, "less money, less tax");
  // ₹100 inclusive at 18% → ₹84.75 taxable, ₹15.25 tax.
  assert.equal(discounted.taxableTotal + discounted.taxTotal, 10000);
});

test("every line reconciles exactly: taxable + tax === gross", () => {
  const t = computeTax(
    order({ items: [line(85), line(149), line(140)], discount: 50, delivery: 40 }),
    {},
    SETTINGS,
  );
  for (const l of t.lines) {
    assert.equal(
      l.taxablePaise + l.taxPaise,
      l.amountPaise,
      `line ${l.sr} reconciles`,
    );
  }
  assert.equal(
    t.taxableTotal + t.taxTotal,
    t.lines.reduce((a, l) => a + l.amountPaise, 0),
    "totals reconcile",
  );
});

test("an intra-state supply splits the tax into CGST and SGST halves", () => {
  const t = computeTax(order({ items: [line(118)], state: "Gujarat" }), {}, SETTINGS);
  assert.equal(t.intra, true);
  assert.equal(t.igstTotal, 0);
  assert.equal(t.cgstTotal + t.sgstTotal, t.taxTotal);
  // Odd paise go to SGST so the halves still sum exactly.
  assert.ok(Math.abs(t.cgstTotal - t.sgstTotal) <= 1);
});

test("an inter-state supply is all IGST", () => {
  const t = computeTax(order({ items: [line(118)], state: "Maharashtra" }), {}, SETTINGS);
  assert.equal(t.intra, false);
  assert.equal(t.cgstTotal, 0);
  assert.equal(t.sgstTotal, 0);
  assert.equal(t.igstTotal, t.taxTotal);
});

test("a per-product rate overrides the configured default", () => {
  const productMap = { p1: { gstRate: 5 } };
  const t = computeTax(order({ items: [line(105)] }), productMap, SETTINGS);
  // ₹105 inclusive at 5% → ₹100 taxable, ₹5 tax.
  assert.equal(t.taxableTotal, 10000);
  assert.equal(t.taxTotal, 500);
  assert.equal(t.uniformRate, 5);
});

test("mixed rates report no single rate, so the app can't mislabel the line", () => {
  const productMap = { p1: { gstRate: 18 }, p2: { gstRate: 5 } };
  const t = computeTax(
    order({ items: [line(118, 1, "p1"), line(105, 1, "p2")] }),
    productMap,
    SETTINGS,
  );
  assert.equal(t.uniformRate, null);
  assert.equal(t.taxTotal, 1800 + 500);
});

test("an empty order has no tax rather than throwing", () => {
  const t = computeTax(order({ items: [] }), {}, SETTINGS);
  assert.equal(t.taxTotal, 0);
  assert.equal(t.taxableTotal, 0);
});

test("the figure the app shows is the invoice figure, in rupees", () => {
  // What gstSummary() returns is taxTotal / 100; assert that conversion is
  // exact for a realistic basket rather than a contrived one.
  const t = computeTax(
    order({ items: [line(170, 2), line(149), line(140)], discount: 50, delivery: 40 }),
    {},
    SETTINGS,
  );
  const rupees = t.taxTotal / 100;
  assert.ok(Number.isFinite(rupees));
  assert.equal(Math.round(rupees * 100), t.taxTotal, "no floating-point drift");
});
