import mongoose from "mongoose";
import BulkInquiry from "../../bulkInquiry/bulkInquiry.model.js";
import User from "../../user/user.model.js";
import ApiError from "../../../utils/ApiError.js";
import logger from "../../../config/logger.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";
import { getStoreSettings } from "../settings/storeSettings.js";
import { sendMail } from "../../../services/mail.service.js";
import { inr } from "../../order/refundView.js";
import {
  BULK_STATUSES,
  PAYMENT_STATUS_LABELS,
  normalizeStatus,
  statusFilterValue,
} from "../../bulkInquiry/bulkRequest.constants.js";
import {
  buildItems,
  createRequest,
  ensureRequestNumber,
  notifyCustomer,
  notifyStatus,
  pushEvent,
  setStatus,
  toAdminView,
} from "../../bulkInquiry/bulkRequest.service.js";
import { computeQuote, taxForQuote } from "../../bulkInquiry/bulkRequest.quote.js";
import {
  bulkInvoiceHtml,
  bulkInvoicePdf,
  invoiceLinkFor,
  issueBulkInvoice,
} from "../../bulkInquiry/bulkRequest.invoice.js";

/**
 * Admin → Bulk Orders: the store's hand-managed bulk requests. Quote, tax
 * invoice (own number series), send, and a manually recorded payment.
 *
 * Bulk requests are not orders: nothing here touches stock, the payment
 * gateway, or the order / payment / analytics collections.
 */

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const actor = (req) => req?.admin?.name ?? req?.admin?.email ?? "admin";
const plain = (doc) => (doc?.toObject ? doc.toObject() : doc);

const notFound = () => ApiError.notFound("BULK_ORDER_NOT_FOUND", "Bulk order not found");

const loadDoc = async (id) => {
  const doc = await BulkInquiry.findById(id);
  if (!doc) throw notFound();
  await ensureRequestNumber(doc);
  return doc;
};

const userFor = async (userId) =>
  userId ? User.findById(userId).select("name email phone").lean().catch(() => null) : null;

const adminView = async (doc) => toAdminView(doc, await userFor(plain(doc).userId));

const assertOpen = (doc) => {
  if (normalizeStatus(doc.status) === "cancelled") {
    throw ApiError.conflict("REQUEST_CANCELLED", "This bulk request is cancelled. Reopen it first.");
  }
};

const hasQuote = (doc) => Boolean(doc.quote?.lines?.length);

// ---------------------------------------------------------------------------
// List / counts / customers
// ---------------------------------------------------------------------------

export const buildFilter = ({ status, search, customer } = {}) => {
  const and = [];
  if (status && status !== "all") {
    const v = statusFilterValue(normalizeStatus(status));
    and.push({ status: typeof v === "string" ? v : mongoose.trusted(v) });
  }
  if (search) {
    const rx = new RegExp(escapeRegex(search), "i");
    and.push({
      $or: [
        { requestNumber: rx },
        { businessName: rx },
        { email: rx },
        { phone: rx },
        { contactName: rx },
        { "billing.businessName": rx },
        { "billing.email": rx },
        { "billing.phone": rx },
        { "billing.contactName": rx },
        // documents from before bulk requests
        { _id: rx },
        { name: rx },
        { institution: rx },
        { productsNeeded: rx },
      ],
    });
  }
  if (customer) {
    const c = customer.trim();
    and.push({ $or: [{ userId: c }, { email: c.toLowerCase() }, { "billing.email": c.toLowerCase() }] });
  }
  if (!and.length) return {};
  return and.length === 1 ? and[0] : { $and: and };
};

/** Per-status totals (legacy statuses folded in), ignoring any status filter. */
export const counts = async ({ search, customer } = {}) => {
  const values = await Promise.all(
    BULK_STATUSES.map((s) => BulkInquiry.countDocuments(buildFilter({ status: s, search, customer }))),
  );
  const out = Object.fromEntries(BULK_STATUSES.map((s, i) => [s, values[i]]));
  out.all = values.reduce((a, b) => a + b, 0);
  return out;
};

export const list = async (q = {}) => {
  const { page, limit, skip } = parsePagination(q);
  const filter = buildFilter(q);
  const [docs, total, statusCounts] = await Promise.all([
    BulkInquiry.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    BulkInquiry.countDocuments(filter),
    counts({ search: q.search, customer: q.customer }),
  ]);
  const userIds = [...new Set(docs.map((d) => d.userId).filter(Boolean))];
  const users = userIds.length
    ? await User.find({ _id: mongoose.trusted({ $in: userIds }) }).select("name email phone").lean()
    : [];
  const byId = Object.fromEntries(users.map((u) => [u._id, u]));
  return {
    data: docs.map((d) => toAdminView(d, byId[d.userId] ?? null)),
    meta: { ...buildMeta(page, limit, total), counts: statusCounts },
  };
};

/** New requests nobody has picked up yet — drives the sidebar badge. */
export const newCount = async () => ({
  count: await BulkInquiry.countDocuments({ status: "received" }),
});

/**
 * Who a bill can be made out to: app users (name / email / phone) merged with
 * past bulk billing contacts, keyed by email. At most 20.
 */
export const customers = async ({ search } = {}) => {
  const rx = search ? new RegExp(escapeRegex(search), "i") : null;
  const [users, contacts] = await Promise.all([
    rx
      ? User.find({ $or: [{ name: rx }, { email: rx }, { phone: rx }] }).select("name email phone").limit(20).lean()
      : [],
    BulkInquiry.find(
      rx
        ? {
            $or: [
              { "billing.businessName": rx },
              { "billing.contactName": rx },
              { "billing.email": rx },
              { "billing.phone": rx },
              { "billing.gstin": rx },
              { businessName: rx },
              { email: rx },
            ],
          }
        : {},
    )
      .sort({ createdAt: -1 })
      .limit(200)
      .lean(),
  ]);

  // Every request of the matched people, for requestCount / lastRequestAt / latest billing.
  const userIds = users.map((u) => u._id);
  const emails = [
    ...new Set(
      [...users.map((u) => u.email), ...contacts.map((d) => d.billing?.email ?? d.email)]
        .filter(Boolean)
        .map((e) => e.toLowerCase()),
    ),
  ];
  const related =
    userIds.length || emails.length
      ? await BulkInquiry.find({
          $or: [
            ...(userIds.length ? [{ userId: mongoose.trusted({ $in: userIds }) }] : []),
            ...(emails.length
              ? [{ "billing.email": mongoose.trusted({ $in: emails }) }, { email: mongoose.trusted({ $in: emails }) }]
              : []),
          ],
        })
          .sort({ createdAt: -1 })
          .lean()
      : [];
  const pool = new Map([...contacts, ...related].map((d) => [d._id, d]));
  const requests = [...pool.values()].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));

  const entries = new Map(); // key: email (or user id when no email)
  const keyFor = (email, userId) => (email ? `e:${email.toLowerCase()}` : `u:${userId}`);
  for (const u of users) {
    entries.set(keyFor(u.email, u._id), {
      userId: u._id,
      name: u.name ?? null,
      businessName: null,
      email: u.email ?? null,
      phone: u.phone ?? null,
      gstin: null,
      requestCount: 0,
      lastRequestAt: null,
    });
  }
  for (const d of requests) {
    const email = (d.billing?.email ?? d.email ?? "").toLowerCase() || null;
    const byUser = d.userId ? [...entries.values()].find((e) => e.userId === d.userId) : null;
    const k = byUser ? keyFor(byUser.email, byUser.userId) : email || d.userId ? keyFor(email, d.userId) : null;
    if (!k) continue;
    let e = entries.get(k);
    if (!e) {
      e = {
        userId: d.userId ?? null,
        name: d.billing?.contactName ?? d.contactName ?? d.name ?? null,
        businessName: null,
        email,
        phone: null,
        gstin: null,
        requestCount: 0,
        lastRequestAt: null,
      };
      entries.set(k, e);
    }
    e.requestCount += 1;
    // `requests` is newest first: the first one seen carries the latest billing.
    if (!e.lastRequestAt) {
      e.lastRequestAt = d.createdAt;
      e.businessName = d.billing?.businessName ?? d.businessName ?? d.institution ?? null;
      e.gstin = d.billing?.gstin ?? null;
      e.phone = e.phone ?? d.billing?.phone ?? d.phone ?? null;
      e.userId = e.userId ?? d.userId ?? null;
    }
  }
  return [...entries.values()]
    .sort(
      (a, b) =>
        (b.lastRequestAt ? new Date(b.lastRequestAt).getTime() : 0) -
          (a.lastRequestAt ? new Date(a.lastRequestAt).getTime() : 0) ||
        String(a.name ?? a.businessName ?? "").localeCompare(String(b.name ?? b.businessName ?? "")),
    )
    .slice(0, 20);
};

export const getById = async (id) => {
  const doc = await BulkInquiry.findById(id).lean();
  if (!doc) throw notFound();
  return adminView(doc);
};

// ---------------------------------------------------------------------------
// Update (status / note / billing)
// ---------------------------------------------------------------------------

const billingSnapshot = (doc) => JSON.parse(JSON.stringify(plain(doc).billing ?? {}));

const applyBilling = (doc, patch) => {
  const b = doc.billing;
  for (const k of ["businessName", "contactName", "email", "phone", "gstin"]) {
    if (patch[k] !== undefined) b[k] = patch[k];
  }
  if (patch.address) {
    for (const k of ["line1", "line2", "city", "state", "pincode"]) {
      if (patch.address[k] !== undefined) b.address[k] = patch.address[k];
    }
  }
};

/** Payment marked paid as a side effect of the status moving to paid. */
const markPaidInFull = (doc) => {
  if (doc.payment.status === "paid") return;
  doc.payment.status = "paid";
  doc.payment.amountPaid = doc.invoice?.total ?? doc.quote?.total ?? doc.payment.amountPaid ?? 0;
  doc.payment.paidAt = doc.payment.paidAt ?? new Date();
};

export const update = async (id, body, req) => {
  const doc = await loadDoc(id);
  const before = { status: normalizeStatus(doc.status), adminNote: doc.adminNote, quotedAmount: doc.quotedAmount };
  const after = {};
  let billingChange = null;

  if (body.billing) {
    const prevBilling = billingSnapshot(doc);
    const prevState = doc.billing?.address?.state ?? null;
    applyBilling(doc, body.billing);
    if (!doc.billing.businessName) doc.billing.businessName = doc.businessName ?? doc.institution ?? doc.name;
    billingChange = { before: prevBilling, after: billingSnapshot(doc) };
    // The tax split follows the billing state.
    if (hasQuote(doc) && (doc.billing.address?.state ?? null) !== prevState) {
      const t = taxForQuote(plain(doc).quote, doc.billing.address?.state, await getStoreSettings());
      doc.quote.taxableValue = t.taxableValue;
      doc.quote.tax = t.tax;
    }
    pushEvent(doc, "billing_updated", "Billing details updated", { by: actor(req) });
  }
  if (body.adminNote !== undefined) doc.adminNote = body.adminNote;
  if (body.quotedAmount !== undefined) doc.quotedAmount = body.quotedAmount;

  let changedTo = null;
  if (body.status !== undefined) {
    const target = body.status;
    if (target === "quoted" && !hasQuote(doc)) {
      throw ApiError.badRequest("NO_QUOTE", "Add a quote before marking this request quoted.");
    }
    if (target === "invoiced" && !doc.invoice?.number) {
      throw ApiError.badRequest("NO_INVOICE", "Generate the invoice before marking this request invoiced.");
    }
    if (target === "paid") markPaidInFull(doc);
    if (setStatus(doc, target, { by: actor(req) })) changedTo = target;
  }

  await doc.save();
  Object.assign(after, { status: normalizeStatus(doc.status), adminNote: doc.adminNote, quotedAmount: doc.quotedAmount });
  if (billingChange) {
    before.billing = billingChange.before;
    after.billing = billingChange.after;
  }
  await writeAudit({ req, action: "bulk_order.update", resource: "bulk_order", resourceId: doc._id, before, after });
  if (changedTo) await notifyStatus(doc, changedTo);
  return adminView(doc);
};

// ---------------------------------------------------------------------------
// Quote
// ---------------------------------------------------------------------------

export const putQuote = async (id, body, req) => {
  const doc = await loadDoc(id);
  assertOpen(doc);
  const beforeTotal = doc.quote?.total ?? null;
  const quote = await computeQuote(body, {
    state: doc.billing?.address?.state ?? null,
    settings: await getStoreSettings(),
  });
  doc.quote = quote;
  doc.quotedAmount = quote.total; // legacy column
  pushEvent(doc, "quote_updated", `Quote saved — total ${inr(quote.total)}`, { by: actor(req) });

  let changedTo = null;
  if (["received", "in_review"].includes(normalizeStatus(doc.status))) {
    if (setStatus(doc, "quoted", { by: actor(req) })) changedTo = "quoted";
  }
  await doc.save();
  await writeAudit({
    req,
    action: "bulk_order.quote",
    resource: "bulk_order",
    resourceId: doc._id,
    before: { total: beforeTotal },
    after: { total: quote.total, lines: quote.lines.length, discount: quote.discount, delivery: quote.delivery },
  });
  if (changedTo) await notifyStatus(doc, changedTo);
  return adminView(doc);
};

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------

const requireQuote = (doc) => {
  if (!hasQuote(doc)) throw ApiError.badRequest("NO_QUOTE", "Save a quote first — the invoice is made from it.");
};
const requireInvoice = (doc) => {
  if (!doc.invoice?.number) throw ApiError.badRequest("NO_INVOICE", "Generate the invoice first.");
};

export const generateInvoice = async (id, req) => {
  const doc = await loadDoc(id);
  assertOpen(doc);
  requireQuote(doc);
  if (!doc.billing?.address?.state) {
    // Place of Supply decides CGST+SGST vs IGST; a tax invoice cannot guess it.
    throw ApiError.badRequest("BILLING_STATE_REQUIRED", "Add the billing state (Place of Supply) before generating the invoice.", {
      field: "billing.address.state",
    });
  }
  const { warnings } = await issueBulkInvoice(doc);
  const { number, revision } = doc.invoice;
  pushEvent(doc, "invoice_generated", revision > 1 ? `Invoice ${number} regenerated (revision ${revision})` : `Invoice ${number} generated`, {
    by: actor(req),
  });
  if (["received", "in_review", "quoted"].includes(normalizeStatus(doc.status))) {
    // The customer hears about it when the admin sends it (POST /:id/send).
    setStatus(doc, "invoiced", { by: actor(req) });
  }
  await doc.save();
  await writeAudit({
    req,
    action: "bulk_order.invoice",
    resource: "bulk_order",
    resourceId: doc._id,
    after: { number, revision, total: doc.invoice.total },
  });
  return { ...(await adminView(doc)), warnings };
};

export const invoicePreview = async (id) => {
  const doc = await BulkInquiry.findById(id).lean();
  if (!doc) throw notFound();
  requireQuote(doc);
  return bulkInvoiceHtml(doc);
};

export const invoicePdf = async (id) => {
  const doc = await BulkInquiry.findById(id).lean();
  if (!doc) throw notFound();
  requireInvoice(doc);
  return bulkInvoicePdf(doc);
};

// ---------------------------------------------------------------------------
// Send — ONLY to the request's own billing email and its own user
// ---------------------------------------------------------------------------

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/** "+91 98765-43210" → "919876543210"; a bare 10-digit number gets India's 91. Null when unusable. */
export const whatsappDigits = (phone) => {
  const d = String(phone ?? "").replace(/\D/g, "");
  if (d.length === 10) return `91${d}`;
  return d.length >= 8 && d.length <= 15 ? d : null;
};

export const send = async (id, body, req) => {
  const doc = await loadDoc(id);
  assertOpen(doc);
  requireInvoice(doc);
  const d = plain(doc);
  const { number } = d.invoice;
  const total = d.invoice.total;
  const link = invoiceLinkFor(d);
  const name = d.billing?.contactName || d.contactName || d.billing?.businessName || d.businessName || "";
  const settings = await getStoreSettings();
  const store = settings?.general?.storeName ?? "Carnet MMM";

  // --- email: the request's own billing address, never anything from the body
  const email = { sent: false, to: null };
  if (body.email !== false) {
    const to = d.billing?.email || d.email || null;
    email.to = to;
    if (to) {
      try {
        const { bytes, filename } = await bulkInvoicePdf(d);
        const greeting = name ? `Hi ${esc(name.split(" ")[0])},` : "Hello,";
        const intro =
          `<p style="margin:0 0 10px">${greeting}</p>` +
          `<p style="margin:0 0 10px">Please find the tax invoice <b>${esc(number)}</b> for your bulk request ` +
          `<b>${esc(d.requestNumber)}</b> (total <b>${esc(inr(total))}</b>) below. A PDF copy is attached.</p>` +
          `<p style="margin:0">You can also <a href="${esc(link)}">view or download the invoice here</a> (link valid for 30 days).</p>`;
        const html = await bulkInvoiceHtml(d, { email: true, intro });
        const text =
          `${name ? `Hi ${name.split(" ")[0]},` : "Hello,"}\n\n` +
          `Your tax invoice ${number} for bulk request ${d.requestNumber} (total ${inr(total)}) is attached as a PDF.\n` +
          `View or download it: ${link}\n\n— ${store}`;
        const res = await sendMail({
          to,
          subject: `Invoice ${number} for your ${store} bulk request ${d.requestNumber}`,
          html,
          text,
          attachments: [{ filename, content: bytes, contentType: "application/pdf" }],
        });
        email.sent = res?.sent !== false;
      } catch (err) {
        logger.warn({ err, requestId: d._id }, "bulk invoice email failed");
      }
    }
  }

  // --- push: the request's own user only
  const push = { sent: false };
  if (body.push !== false && d.userId) {
    push.sent = (
      await notifyCustomer(d, {
        title: `Invoice ${number} for ${d.requestNumber}`,
        body: `Total ${inr(total)}. Tap to view or download your invoice.`,
      })
    ).sent;
  }

  const digits = whatsappDigits(d.billing?.phone || d.phone);
  const message =
    `Hello${name ? ` ${name.split(" ")[0]}` : ""}, your ${store} invoice ${number} for bulk request ` +
    `${d.requestNumber} is ready. Total: ${inr(total)}. View / download: ${link}`;
  const whatsappUrl = digits ? `https://wa.me/${digits}?text=${encodeURIComponent(message)}` : null;

  const channels = [...(email.sent ? ["email"] : []), ...(push.sent ? ["push"] : [])];
  if (channels.length) {
    doc.invoice.sentAt = new Date();
    doc.invoice.sentVia = [...new Set([...(doc.invoice.sentVia ?? []), ...channels])];
  }
  pushEvent(
    doc,
    "invoice_sent",
    channels.length ? `Invoice ${number} sent (${channels.join(", ")})` : `Invoice ${number} — nothing was delivered`,
    {
      by: actor(req),
      note: [email.to ? `Email: ${email.to}${email.sent ? "" : " (failed)"}` : null, d.userId && body.push !== false ? `Push: ${push.sent ? "sent" : "failed"}` : null]
        .filter(Boolean)
        .join(" · ") || null,
    },
  );
  await doc.save();
  await writeAudit({
    req,
    action: "bulk_order.send",
    resource: "bulk_order",
    resourceId: doc._id,
    meta: { number, revision: d.invoice.revision, email, push },
  });
  return { sentAt: doc.invoice.sentAt ?? null, email, push, whatsappUrl };
};

// ---------------------------------------------------------------------------
// Payment (recorded by hand)
// ---------------------------------------------------------------------------

export const recordPayment = async (id, body, req) => {
  const doc = await loadDoc(id);
  assertOpen(doc);
  const before = JSON.parse(JSON.stringify(plain(doc).payment ?? {}));
  const total = doc.invoice?.total ?? doc.quote?.total ?? null;

  let amountPaid;
  if (body.status === "paid") {
    // "Paid" means paid in full. A smaller amount is a part payment (or the
    // quote needs a discount), never a silent "Paid" with a balance left over.
    if (total != null && body.amountPaid != null && body.amountPaid < total - 0.005) {
      throw ApiError.badRequest(
        "PAID_BELOW_TOTAL",
        `Paid in full means ${inr(total)}. Choose "Partially paid" for a smaller amount, or change the quote.`,
        { field: "amountPaid" },
      );
    }
    amountPaid = total ?? body.amountPaid ?? 0;
  }
  else if (body.status === "partial") {
    if (!(body.amountPaid > 0)) {
      throw ApiError.badRequest("VALIDATION_ERROR", "Enter the amount received.", { field: "amountPaid" });
    }
    amountPaid = body.amountPaid;
  } else amountPaid = 0;
  if (total != null && amountPaid > total) {
    throw ApiError.badRequest("AMOUNT_EXCEEDS_TOTAL", `The amount can't be more than the total (${inr(total)}).`, {
      field: "amountPaid",
    });
  }

  doc.payment = {
    status: body.status,
    amountPaid,
    method: body.method ?? (body.status === "unpaid" ? null : doc.payment?.method ?? null),
    reference: body.reference ?? null,
    paidAt: body.status === "unpaid" ? null : body.paidAt ?? new Date(),
    note: body.note ?? null,
  };
  pushEvent(
    doc,
    "payment_recorded",
    `Payment: ${PAYMENT_STATUS_LABELS[body.status]}${amountPaid ? ` — ${inr(amountPaid)}` : ""}`,
    { by: actor(req), note: body.note ?? null },
  );

  let changedTo = null;
  const current = normalizeStatus(doc.status);
  if (body.status === "paid" && current !== "completed") {
    if (setStatus(doc, "paid", { by: actor(req) })) changedTo = "paid";
  } else if (body.status !== "paid" && current === "paid") {
    // Payment withdrawn / corrected: step back without messaging the customer.
    setStatus(doc, doc.invoice?.number ? "invoiced" : hasQuote(doc) ? "quoted" : "in_review", { by: actor(req) });
  }

  await doc.save();
  await writeAudit({
    req,
    action: "bulk_order.payment",
    resource: "bulk_order",
    resourceId: doc._id,
    before,
    after: JSON.parse(JSON.stringify(plain(doc).payment)),
  });
  if (changedTo) await notifyStatus(doc, changedTo);
  return adminView(doc);
};

// ---------------------------------------------------------------------------
// Create ("Generate new bill")
// ---------------------------------------------------------------------------

export const create = async (body, req) => {
  let fields;
  if (body.customer.userId) {
    const user = await User.findById(body.customer.userId).select("name email phone").lean();
    if (!user) throw ApiError.notFound("CUSTOMER_NOT_FOUND", "This customer no longer exists.");
    const latest = await BulkInquiry.findOne({ userId: user._id }).sort({ createdAt: -1 }).lean();
    const lb = latest?.billing ?? {};
    const businessName = lb.businessName || latest?.businessName || user.name || user.email;
    fields = {
      userId: user._id,
      businessName,
      contactName: user.name ?? null,
      email: user.email ?? null,
      phone: user.phone ?? null,
      billing: {
        businessName,
        contactName: user.name ?? null,
        email: user.email ?? null,
        phone: user.phone ?? null,
        gstin: lb.gstin ?? null,
        address: lb.address ?? {},
      },
    };
  } else {
    const c = body.customer;
    fields = {
      userId: null,
      businessName: c.businessName,
      contactName: c.contactName ?? null,
      email: c.email,
      phone: c.phone ?? null,
      billing: {
        businessName: c.businessName,
        contactName: c.contactName ?? null,
        email: c.email,
        phone: c.phone ?? null,
        gstin: c.gstin ?? null,
        address: c.address ?? {},
      },
    };
  }

  // Product lines follow the same rule as in the app: buyable by that customer.
  const items = await buildItems(body.items ?? [], { userId: fields.userId });
  // Price before creating, so an invalid quote leaves nothing behind.
  const quote = body.quote
    ? await computeQuote(body.quote, { state: fields.billing.address?.state ?? null, settings: await getStoreSettings() })
    : null;

  const doc = await createRequest({ ...fields, items }, { source: "admin", by: actor(req) });
  let changedTo = null;
  if (quote) {
    doc.quote = quote;
    doc.quotedAmount = quote.total;
    pushEvent(doc, "quote_updated", `Quote saved — total ${inr(quote.total)}`, { by: actor(req) });
    if (setStatus(doc, "quoted", { by: actor(req) })) changedTo = "quoted";
    await doc.save();
  }
  await writeAudit({
    req,
    action: "bulk_order.create",
    resource: "bulk_order",
    resourceId: doc._id,
    after: { requestNumber: doc.requestNumber, userId: doc.userId, businessName: doc.businessName, total: quote?.total ?? null },
  });
  if (changedTo) await notifyStatus(doc, changedTo);
  return adminView(doc);
};
