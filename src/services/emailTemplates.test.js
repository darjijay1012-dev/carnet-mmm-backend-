import test from "node:test";
import assert from "node:assert/strict";

import * as T from "./emailTemplates.js";

/**
 * Properties every transactional email has to hold, whatever the copy says.
 * These are the things that silently break: a missing text part lands the mail
 * in spam, a missing footer link breaks a Play requirement, and an unescaped
 * customer string is an injection into someone's inbox.
 */

const ORDER = {
  name: "Demo One",
  orderNumber: "CN-481920",
  items: [
    { name: "Classmate Spiral Notebook A5", qty: 2, price: 85 },
    { name: "Camel Watercolour 12", qty: 1, price: 149 },
  ],
  subtotal: 319,
  delivery: 40,
  gst: 55,
  gstRate: 18,
  total: 359,
};

const ALL = {
  otpLogin: T.otpLogin({ code: "123456", ttlMinutes: 10 }),
  otpSignup: T.otpSignup({ code: "123456", ttlMinutes: 10, name: "Demo" }),
  welcome: T.welcome({ name: "Demo" }),
  orderConfirmation: T.orderConfirmation({ ...ORDER, paymentMethod: "online" }),
  orderShipped: T.orderShipped({ ...ORDER, trackingUrl: "https://x.test/t/1" }),
  orderOutForDelivery: T.orderOutForDelivery({ ...ORDER }),
  orderDelivered: T.orderDelivered({ ...ORDER }),
  orderCancelled: T.orderCancelled({ ...ORDER, reason: "Ordered by mistake", refundExpected: true }),
  refundProcessed: T.refundProcessed({ name: "Demo", orderNumber: "CN-1", amount: 210 }),
  supportReply: T.supportReply({ name: "Demo", subject: "Where is it?", message: "On its way." }),
  bulkInquiryAlert: T.bulkInquiryAlert({ name: "School", phone: "+919601313952", productsNeeded: "500 notebooks" }),
  dailySalesDigest: T.dailySalesDigest({ date: "19 Oct", orders: 2, revenue: 100, pending: 1 }),
  lowStockAlert: T.lowStockAlert({ products: [{ name: "Pen", stock: 2 }] }),
  adminInvite: T.adminInvite({ name: "A", invitedBy: "B", role: "Manager", link: "https://x.test/i", hours: 48 }),
  adminPasswordReset: T.adminPasswordReset({ name: "A", link: "https://x.test/r", minutes: 30 }),
};

for (const [name, mail] of Object.entries(ALL)) {
  test(`${name}: has a subject, a text part and an html part`, () => {
    assert.ok(mail.subject?.length > 0, "subject");
    // HTML-only mail scores badly with spam filters, and some of these carry
    // login codes — landing in spam is indistinguishable from being broken.
    assert.ok(mail.text?.length > 0, "text alternative");
    assert.ok(mail.html?.includes("<!doctype html>"), "html document");
  });

  test(`${name}: carries the branded shell and footer`, () => {
    assert.ok(mail.html.includes("email-logo.png"), "logo image");
    assert.ok(mail.html.includes('alt="Carnet MMM"'), "logo alt text");
    assert.ok(mail.html.includes('width="36"'), "explicit logo width");
    assert.ok(mail.html.includes("M.G. Road"), "store address");
    assert.ok(mail.html.includes("96013 13952"), "store phone");
    assert.ok(mail.html.includes("/privacy"), "privacy link");
    assert.ok(mail.html.includes("/delete-account"), "delete-account link");
  });

  test(`${name}: the text part repeats the footer for plain-text readers`, () => {
    assert.ok(mail.text.includes("96013 13952"), "phone");
    assert.ok(mail.text.includes("/delete-account"), "delete-account link");
  });
}

test("OTP emails show the code and its expiry prominently", () => {
  for (const m of [ALL.otpLogin, ALL.otpSignup]) {
    assert.ok(m.html.includes("123456"), "code in html");
    assert.ok(m.html.includes("Expires in 10 minutes"), "expiry in html");
    assert.ok(m.subject.includes("123456"), "code in subject, for the lock screen");
    assert.ok(m.text.includes("123456"), "code in text");
  }
});

test("order emails list the items and the money rows", () => {
  for (const m of [
    ALL.orderConfirmation,
    ALL.orderShipped,
    ALL.orderOutForDelivery,
    ALL.orderDelivered,
    ALL.orderCancelled,
  ]) {
    assert.ok(m.html.includes("Classmate Spiral Notebook A5"), "item name");
    assert.ok(m.html.includes("Subtotal"), "subtotal row");
    assert.ok(m.html.includes("Total"), "total row");
    assert.ok(m.html.includes("GST (18%)"), "gst row");
  }
});

test("a shipped order links to tracking; one without a URL shows no dead button", () => {
  assert.ok(ALL.orderShipped.html.includes("https://x.test/t/1"), "tracking link");
  assert.ok(ALL.orderShipped.text.includes("https://x.test/t/1"), "link in text too");
  assert.ok(
    !ALL.orderOutForDelivery.html.includes("Track your order"),
    "no tracking button when there is no URL",
  );
});

test("a cancelled paid order promises the refund; an unpaid one does not", () => {
  assert.ok(ALL.orderCancelled.html.includes("refund of the amount you paid has been initiated"), "refund promised when paid");
  const unpaid = T.orderCancelled({ ...ORDER, refundExpected: false });
  assert.ok(unpaid.html.includes("Nothing has been charged"), "no false promise when unpaid");
});

test("customer-supplied text is escaped, not injected", () => {
  const m = T.supportReply({
    name: "Demo",
    subject: "<script>alert(1)</script>",
    message: "a & b < c",
  });
  assert.ok(!m.html.includes("<script>"), "no raw script tag");
  assert.ok(m.html.includes("&lt;script&gt;"), "escaped instead");
  assert.ok(m.html.includes("a &amp; b &lt; c"), "ampersand and angle escaped");
});

test("every subject is single-line, so clients cannot be header-injected", () => {
  for (const [name, mail] of Object.entries(ALL)) {
    assert.ok(!/[\r\n]/.test(mail.subject), `${name} subject has no newline`);
  }
});

test("order emails price each line from the order (unitPrice / lineTotal), never ₹0", () => {
  const m = T.orderConfirmation({
    name: "Demo",
    orderNumber: "CN-1",
    items: [{ name: "Gel Pen", qty: 3, unitPrice: 10, lineTotal: 30 }],
    subtotal: 30,
    total: 30,
    paymentMethod: "online",
  });
  assert.ok(m.html.includes("₹30"), "line total in html");
  assert.ok(m.text.includes("Gel Pen × 3 — ₹30"), "line total in text");
  assert.ok(m.subject.includes("placed"), "placed, not confirmed — the store confirms separately");
});

test("status emails keep HTML tags out of the plain-text part", () => {
  for (const m of [ALL.orderShipped, ALL.orderOutForDelivery, ALL.orderDelivered, ALL.orderCancelled]) {
    assert.ok(!m.text.includes("<strong") && !m.text.includes("</strong>"), "no tags in text part");
    assert.ok(m.text.includes("CN-481920"), "order number survives");
  }
});

test("refund email: Razorpay processed → 5–7 working days, never claims the money arrived", () => {
  const m = T.refundProcessed({ name: "Demo", orderNumber: "CN-1", amount: 10, bankReference: "633315837766" });
  assert.ok(m.text.includes("Razorpay has processed your refund of ₹10"), "says Razorpay processed it");
  assert.ok(m.text.includes("5–7 working days"), "sets the timing");
  assert.ok(m.text.includes("633315837766"), "bank reference shown");
  for (const word of [/credited/i, /received/i, /in your account now/i]) {
    assert.ok(!word.test(m.text) && !word.test(m.html), `no "${word}" claim`);
  }
  const manual = T.refundProcessed({ name: "Demo", orderNumber: "CN-2", amount: 300, manual: true, bankReference: "UTR1" });
  assert.ok(manual.text.includes("sent your refund of ₹300"), "manual refund wording");
  assert.ok(!manual.text.includes("Razorpay"), "manual refunds do not mention Razorpay");
});
