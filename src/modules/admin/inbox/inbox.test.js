import test from "node:test";
import assert from "node:assert/strict";

import {
  listSchema,
  sendMessageSchema,
  statusSchema,
} from "./inbox.validation.js";
import { STATUS_FROM_DB, STATUS_TO_DB, toListRow, toMessage } from "./inbox.service.js";

/* ── status vocabulary ───────────────────────────────────────────────── */

test("admin statuses map onto the ticket model both ways", () => {
  assert.equal(STATUS_TO_DB.open, "open");
  // The admin says "pending"; SupportTicket stores "in_progress".
  assert.equal(STATUS_TO_DB.pending, "in_progress");
  assert.equal(STATUS_TO_DB.resolved, "resolved");
  assert.equal(STATUS_TO_DB.closed, "closed");

  assert.equal(STATUS_FROM_DB.in_progress, "pending");
  assert.equal(STATUS_FROM_DB.open, "open");
  assert.equal(STATUS_FROM_DB.resolved, "resolved");
  assert.equal(STATUS_FROM_DB.closed, "closed");
});

test("every model status round-trips through the admin vocabulary", () => {
  for (const dbStatus of ["open", "in_progress", "resolved", "closed"]) {
    const adminStatus = STATUS_FROM_DB[dbStatus];
    assert.equal(STATUS_TO_DB[adminStatus], dbStatus, `round trip for ${dbStatus}`);
  }
});

/* ── list query validation ───────────────────────────────────────────── */

test("list accepts the filters the admin sends", () => {
  const ok = listSchema.safeParse({
    status: "pending",
    category: "delivery",
    search: "notebook",
    page: "2",
    limit: "25",
  });
  assert.equal(ok.success, true);
  assert.equal(ok.data.page, 2, "page is coerced to a number");
  assert.equal(ok.data.limit, 25);
});

test("list accepts no filters at all", () => {
  assert.equal(listSchema.safeParse({}).success, true);
});

test("list rejects a status or category outside the enum", () => {
  assert.equal(listSchema.safeParse({ status: "archived" }).success, false);
  assert.equal(listSchema.safeParse({ category: "shipping" }).success, false);
});

test("list rejects a limit above the page cap", () => {
  assert.equal(listSchema.safeParse({ limit: 500 }).success, false);
});

/* ── reply validation ────────────────────────────────────────────────── */

test("a reply is accepted under either field name", () => {
  // The admin client posts `body`; older callers post `text`.
  assert.equal(sendMessageSchema.safeParse({ body: "On its way" }).success, true);
  assert.equal(sendMessageSchema.safeParse({ text: "On its way" }).success, true);
});

test("an empty reply is rejected", () => {
  assert.equal(sendMessageSchema.safeParse({}).success, false);
  assert.equal(sendMessageSchema.safeParse({ body: "   " }).success, false);
});

test("a reply longer than the column allows is rejected", () => {
  assert.equal(sendMessageSchema.safeParse({ body: "x".repeat(4001) }).success, false);
});

/* ── status change validation ────────────────────────────────────────── */

test("status change takes the admin vocabulary, not the model's", () => {
  for (const s of ["open", "pending", "resolved", "closed"]) {
    assert.equal(statusSchema.safeParse({ status: s }).success, true, s);
  }
  // "in_progress" is internal; the API speaks "pending".
  assert.equal(statusSchema.safeParse({ status: "in_progress" }).success, false);
  assert.equal(statusSchema.safeParse({ status: "Open" }).success, false);
});

/* ── response shaping ────────────────────────────────────────────────── */

const ticket = {
  _id: "tk_1",
  userId: "u_1",
  subject: "Where is my order?",
  category: "delivery",
  orderId: "CN-455945",
  status: "in_progress",
  adminUnreadCount: 2,
  lastMessageAt: new Date("2026-10-19T10:00:00Z"),
  createdAt: new Date("2026-10-18T09:00:00Z"),
};

test("a list row carries what the admin table renders", () => {
  const row = toListRow(
    ticket,
    { name: "Demo One", phone: "+919601313952", email: "demo1@example.com" },
    { message: "Any update on this?" },
  );
  assert.equal(row.id, "tk_1");
  assert.equal(row.customerName, "Demo One");
  assert.equal(row.customerPhone, "+919601313952");
  assert.equal(row.subject, "Where is my order?");
  assert.equal(row.lastMessagePreview, "Any update on this?");
  assert.equal(row.unreadCount, 2);
  assert.equal(row.status, "pending", "model status is translated for the admin");
  assert.equal(row.avatarInitials, "DO");
  assert.equal(row.orderId, "CN-455945");
});

test("a list row degrades gracefully when the author or last message is missing", () => {
  const row = toListRow(ticket, null, null);
  assert.equal(row.customerName, "Customer");
  assert.equal(row.customerPhone, "");
  assert.equal(row.avatarInitials, "C");
  assert.equal(row.lastMessagePreview, "");
});

test("the last-message preview is truncated rather than sent whole", () => {
  const row = toListRow(ticket, null, { message: "y".repeat(500) });
  assert.equal(row.lastMessagePreview.length, 140);
});

test("sender roles become the authors the admin thread renders", () => {
  const base = { _id: "m1", message: "hello", createdAt: new Date(), attachments: [] };
  assert.equal(toMessage({ ...base, senderRole: "user" }, "tk_1", "Demo One").author, "customer");
  assert.equal(toMessage({ ...base, senderRole: "agent" }, "tk_1", "Demo One").author, "admin");
  assert.equal(toMessage({ ...base, senderRole: "system" }, "tk_1", "Demo One").author, "system");
});

test("an agent message is attributed to Support, a customer message to them", () => {
  const base = { _id: "m1", message: "hello", createdAt: new Date(), attachments: [] };
  assert.equal(
    toMessage({ ...base, senderRole: "agent" }, "tk_1", "Demo One").authorName,
    "Support",
  );
  assert.equal(
    toMessage({ ...base, senderRole: "user" }, "tk_1", "Demo One").authorName,
    "Demo One",
  );
});

test("a message carries its ticket id so the client can key the thread", () => {
  const m = toMessage(
    { _id: "m1", message: "hi", createdAt: new Date(), attachments: ["a.png"], senderRole: "user" },
    "tk_1",
    "Demo One",
  );
  assert.equal(m.conversationId, "tk_1");
  assert.equal(m.body, "hi");
  assert.deepEqual(m.attachments, ["a.png"]);
});
