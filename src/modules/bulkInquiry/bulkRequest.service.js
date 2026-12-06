import mongoose from "mongoose";
import ApiError from "../../utils/ApiError.js";
import logger from "../../config/logger.js";
import BulkInquiry from "./bulkInquiry.model.js";
import Category from "../category/category.model.js";
import Product from "../product/product.model.js";
import Address from "../address/address.model.js";
import { buyableFilter } from "../testMode/testMode.service.js";
import Counter from "../order/counter.model.js";
import { enqueue } from "../notification/notification.service.js";
import { createAdminNotification } from "../admin/notifications/notifications.service.js";
import { getStoreSettings } from "../admin/settings/storeSettings.js";
import { sendMail } from "../../services/mail.service.js";
import { notifySlack } from "../../services/slack.service.js";
import { bulkInquiryAlert } from "../../services/emailTemplates.js";
import { inr } from "../order/refundView.js";
import {
  BULK_STATUS_LABELS,
  CUSTOMER_NOTIFY_STATUSES,
  QUOTE_VISIBLE_STATUSES,
  normalizeStatus,
} from "./bulkRequest.constants.js";
import { verifyInvoiceToken, resolvePublicInvoice, shortLivedInvoiceUrl } from "./bulkRequest.invoice.js";

/**
 * Bulk requests — shared core (customer app, legacy bulk-inquiry endpoint and
 * the admin Bulk Orders module all create and read the same documents).
 *
 * Bulk requests never touch stock, payments or revenue: nothing in here
 * writes a Product (products are only read, to snapshot a requested one) or
 * touches Order or the payment gateway.
 */

const plain = (doc) => (doc?.toObject ? doc.toObject() : doc);

// ---------------------------------------------------------------------------
// Numbers, events, notifications
// ---------------------------------------------------------------------------

/** "BLK-000123" from an atomic counter (unique, concurrency-safe). */
export const nextRequestNumber = async () => {
  const c = await Counter.findOneAndUpdate({ _id: "bulk-request" }, { $inc: { seq: 1 } }, { upsert: true, new: true });
  return `BLK-${String(c.seq).padStart(6, "0")}`;
};

/** Old bulk inquiries have no number; give one the first time it is needed. */
export const ensureRequestNumber = async (doc) => {
  if (!doc.requestNumber) doc.requestNumber = await nextRequestNumber();
  return doc.requestNumber;
};

export const pushEvent = (doc, code, label, { note = null, by = null } = {}) => {
  doc.events.push({ code, label, note, by, at: new Date() });
};

/** Move to `status` (records an event). Returns true when it changed. */
export const setStatus = (doc, status, { by = null, note = null } = {}) => {
  if (normalizeStatus(doc.status) === status) {
    doc.status = status; // silently retire a legacy value (contacted / closed)
    return false;
  }
  doc.status = status;
  pushEvent(doc, status, BULK_STATUS_LABELS[status], { by, note });
  return true;
};

/** Push to the customer's own account only. Never throws. */
export const notifyCustomer = async (doc, { title, body }) => {
  if (!doc.userId) return { sent: false };
  try {
    await enqueue({
      userId: doc.userId,
      type: "bulk_request",
      title,
      body,
      deepLink: `/bulk-requests/${doc._id}`,
      payload: { bulkRequestId: doc._id, requestNumber: doc.requestNumber },
      iconKey: "box",
      tintKey: "primary",
    });
    return { sent: true };
  } catch (err) {
    logger.warn({ err, requestId: doc._id }, "bulk request push failed");
    return { sent: false };
  }
};

/** The push a customer gets when the admin moves the request to `status`. */
export const statusMessage = (doc, status) => {
  const n = doc.requestNumber;
  const total = doc.invoice?.total ?? doc.quote?.total;
  switch (status) {
    case "quoted":
      return { title: `Quote ready for ${n}`, body: `Your quote is ready${total != null ? ` — total ${inr(total)}` : ""}. Tap to view the details.` };
    case "invoiced":
      return { title: `Invoice for ${n}`, body: `Invoice ${doc.invoice?.number ?? ""} for ${inr(total ?? 0)} is ready. Tap to view or download it.` };
    case "paid":
      return { title: `Payment received for ${n}`, body: "Thank you! We've recorded your payment." };
    case "completed":
      return { title: `Bulk request ${n} completed`, body: "Your bulk order is complete. Thank you for choosing Carnet MMM." };
    case "cancelled":
      return { title: `Bulk request ${n} cancelled`, body: "Your bulk request was cancelled. Contact us if you have any questions." };
    default:
      return null;
  }
};

export const notifyStatus = (doc, status) => {
  if (!CUSTOMER_NOTIFY_STATUSES.includes(status)) return Promise.resolve({ sent: false });
  return notifyCustomer(doc, statusMessage(doc, status));
};

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

/** What a requested line is called (views, alerts, legacy "products needed"). */
const itemName = (i) =>
  i.kind === "product"
    ? i.productName ?? "Product"
    : i.kind === "category"
      ? i.categoryName ?? "Category"
      : i.customName ?? "";

const itemView = (i) =>
  i.kind === "product"
    ? {
        id: i._id,
        kind: "product",
        productId: i.productId ?? null,
        categoryId: i.productCategoryId ?? null,
        name: itemName(i),
        brand: i.productBrand ?? null,
        icon: null,
        imageUrl: i.productImageUrl ?? null,
        qty: i.qty,
      }
    : {
        id: i._id,
        kind: i.kind,
        categoryId: i.categoryId ?? null,
        name: itemName(i),
        icon: i.categoryIcon ?? null,
        imageUrl: i.categoryImageUrl ?? null,
        qty: i.qty,
      };

/** Items for a document from before bulk requests: its free-text "products needed". */
const itemsOf = (d) =>
  d.items?.length
    ? d.items.map(itemView)
    : d.productsNeeded
      ? [{ id: `${d._id}-legacy`, kind: "custom", categoryId: null, name: d.productsNeeded.slice(0, 120), icon: null, imageUrl: null, qty: Number.parseInt(d.quantity, 10) || 1 }]
      : [];

const hasQuote = (d) => Boolean(d.quote?.lines?.length);

/** Customer sees the quote once it was shared: quoted or later (never once cancelled). */
const quoteVisibleToCustomer = (d) => hasQuote(d) && QUOTE_VISIBLE_STATUSES.includes(normalizeStatus(d.status));

/**
 * A bill the admin made with "Generate new bill" has no requested items, only
 * quote lines. The customer's list would read "0 items · 0 units", so show the
 * quoted lines as the items instead (customer view only).
 */
const customerItems = (d, quoteShown) => {
  const items = itemsOf(d);
  if (items.length || !quoteShown) return items;
  return d.quote.lines.map((l, i) => ({
    id: l._id ?? `${d._id}-q${i}`,
    kind: "custom",
    categoryId: null,
    name: l.name,
    icon: null,
    imageUrl: null,
    qty: l.qty,
  }));
};

export const toCustomerView = (doc) => {
  const d = plain(doc);
  const status = normalizeStatus(d.status);
  const quoteShown = status !== "cancelled" && quoteVisibleToCustomer(d);
  return {
    id: d._id,
    requestNumber: d.requestNumber ?? null,
    businessName: d.businessName ?? d.institution ?? d.name ?? null,
    email: d.email ?? null,
    phone: d.phone ?? null,
    status,
    statusLabel: BULK_STATUS_LABELS[status],
    items: customerItems(d, quoteShown),
    notes: d.notes ?? null,
    // A cancelled request is void: its quote and invoice no longer apply, so
    // the customer doesn't see them (the admin view still does).
    quote: quoteShown
      ? {
          lines: d.quote.lines.map((l) => ({ name: l.name, qty: l.qty, unitPrice: l.unitPrice, lineTotal: l.lineTotal })),
          subtotal: d.quote.subtotal,
          discount: d.quote.discount,
          delivery: d.quote.delivery,
          total: d.quote.total,
          notes: d.quote.notes ?? null,
          validUntil: d.quote.validUntil ?? null,
        }
      : null,
    invoice: status !== "cancelled" && d.invoice?.number
      ? { number: d.invoice.number, issuedAt: d.invoice.issuedAt, total: d.invoice.total }
      : null,
    payment: { status: d.payment?.status ?? "unpaid" },
    createdAt: d.createdAt,
    updatedAt: d.updatedAt,
  };
};

const billingView = (d) => {
  const b = d.billing ?? {};
  const a = b.address ?? {};
  return {
    businessName: b.businessName ?? null,
    contactName: b.contactName ?? null,
    email: b.email ?? null,
    phone: b.phone ?? null,
    gstin: b.gstin ?? null,
    address: {
      line1: a.line1 ?? null,
      line2: a.line2 ?? null,
      city: a.city ?? null,
      state: a.state ?? null,
      pincode: a.pincode ?? null,
    },
  };
};

export const toAdminView = (doc, user = null) => {
  const d = plain(doc);
  const q = d.quote;
  return {
    ...toCustomerView(d),
    items: itemsOf(d), // what the customer actually asked for (may be none)
    userId: d.userId ?? null,
    source: d.source ?? "app",
    contactName: d.contactName ?? d.name ?? null,
    billing: billingView(d),
    quote: hasQuote(d)
      ? {
          lines: q.lines.map((l) => ({
            id: l._id,
            productId: l.productId ?? null,
            name: l.name,
            hsnCode: l.hsnCode ?? null,
            gstRate: l.gstRate,
            qty: l.qty,
            unitPrice: l.unitPrice,
            lineTotal: l.lineTotal,
          })),
          subtotal: q.subtotal,
          discount: q.discount,
          delivery: q.delivery,
          taxableValue: q.taxableValue,
          tax: { cgst: q.tax?.cgst ?? 0, sgst: q.tax?.sgst ?? 0, igst: q.tax?.igst ?? 0, total: q.tax?.total ?? 0 },
          total: q.total,
          notes: q.notes ?? null,
          validUntil: q.validUntil ?? null,
          updatedAt: q.updatedAt ?? null,
        }
      : null,
    invoice: d.invoice?.number
      ? {
          number: d.invoice.number,
          revision: d.invoice.revision,
          issuedAt: d.invoice.issuedAt,
          total: d.invoice.total,
          sentAt: d.invoice.sentAt ?? null,
          sentVia: d.invoice.sentVia ?? [],
        }
      : null,
    payment: {
      status: d.payment?.status ?? "unpaid",
      amountPaid: d.payment?.amountPaid ?? 0,
      method: d.payment?.method ?? null,
      reference: d.payment?.reference ?? null,
      paidAt: d.payment?.paidAt ?? null,
      note: d.payment?.note ?? null,
    },
    adminNote: d.adminNote ?? null,
    events: (d.events ?? []).map((e) => ({ code: e.code, label: e.label, note: e.note ?? null, at: e.at, by: e.by ?? null })),
    customer: user ? { name: user.name ?? null, email: user.email ?? null, phone: user.phone ?? null } : null,
    // Only requests from the old bulk-inquiry form need the legacy box; new
    // ones also fill those columns, which would just repeat the item list.
    legacy: d.items?.length ? null : {
      name: d.name ?? null,
      institution: d.institution ?? null,
      productsNeeded: d.productsNeeded ?? null,
      quantity: d.quantity ?? null,
      requiredBy: d.requiredBy ?? null,
      quotedAmount: d.quotedAmount ?? null,
    },
  };
};

// ---------------------------------------------------------------------------
// Create
// ---------------------------------------------------------------------------

const MAX_LINE_QTY = 100_000;

/** A category or free-text line. */
const buildOtherItem = (l, i, byId) => {
  if (l.categoryId) {
    const c = byId[l.categoryId];
    if (!c) {
      throw ApiError.badRequest("CATEGORY_NOT_FOUND", "This category is no longer available.", {
        field: `items.${i}.categoryId`,
      });
    }
    return {
      kind: "category",
      categoryId: c._id,
      categoryName: c.name,
      categoryIcon: c.icon ?? null,
      categoryImageUrl: c.featuredBanner?.imageUrl ?? null,
      customName: null,
      qty: l.qty,
    };
  }
  return { kind: "custom", categoryId: null, customName: l.customName, qty: l.qty };
};

/**
 * Turn validated lines (`{ productId? , categoryId?, customName?, qty }`) into
 * stored items, snapshotting each product's name / brand / image / category
 * and each category's name / icon / image (never a price).
 *
 *  - A product must exist and be buyable by `userId` (active; a Test Mode test
 *    product only for a tester) → otherwise 400 PRODUCT_NOT_FOUND.
 *  - The same product twice in one request is merged into one line (quantities
 *    added, capped at the per-line maximum).
 *  - Unknown category → 400 CATEGORY_NOT_FOUND.
 */
export const buildItems = async (lines = [], { userId = null } = {}) => {
  const productIds = [...new Set(lines.map((l) => l.productId).filter(Boolean))];
  const products = productIds.length
    ? await Product.find({ _id: mongoose.trusted({ $in: productIds }), ...(await buyableFilter(userId)) })
        .select("name brand thumbnail images categoryId")
        .lean()
    : [];
  const productById = Object.fromEntries(products.map((p) => [String(p._id), p]));

  const ids = [...new Set(lines.map((l) => l.categoryId).filter(Boolean))];
  const cats = ids.length
    ? await Category.find({ _id: mongoose.trusted({ $in: ids }) }).select("name icon featuredBanner").lean()
    : [];
  const byId = Object.fromEntries(cats.map((c) => [c._id, c]));

  const items = [];
  const productLine = new Map(); // productId → its item (for merging repeats)
  lines.forEach((l, i) => {
    if (l.productId) {
      const p = productById[l.productId];
      if (!p) {
        throw ApiError.badRequest("PRODUCT_NOT_FOUND", "This product is no longer available.", {
          field: `items.${i}.productId`,
        });
      }
      const seen = productLine.get(String(p._id));
      if (seen) {
        seen.qty = Math.min(MAX_LINE_QTY, seen.qty + l.qty);
        return;
      }
      const item = {
        kind: "product",
        productId: String(p._id),
        productName: p.name,
        productBrand: p.brand ?? null,
        productImageUrl: p.thumbnail ?? p.images?.[0] ?? null,
        productCategoryId: p.categoryId ?? null,
        categoryId: null,
        customName: null,
        qty: l.qty,
      };
      productLine.set(item.productId, item);
      items.push(item);
      return;
    }
    items.push(buildOtherItem(l, i, byId));
  });
  return items;
};

/** Old app builds / the old admin panel read these; keep them filled. */
const legacyFields = ({ businessName, contactName, phone, items }) => ({
  name: contactName || businessName,
  institution: businessName,
  productsNeeded:
    items
      .map((i) => `${itemName(i)} × ${i.qty}`)
      .join(", ")
      .slice(0, 2000) || null,
  quantity: items.length ? String(items.reduce((a, i) => a + i.qty, 0)) : null,
  phone: phone ?? null,
});

/**
 * Create a request. `fields` are already validated / normalised.
 * `legacy` overrides the legacy columns (old bulk-inquiry endpoint).
 */
/**
 * The customer's saved delivery address (default first, else most recent) as a
 * billing address, so the invoice has a state / Place of Supply without the
 * admin typing it. Null when the user has none.
 */
const savedBillingAddress = async (userId) => {
  if (!userId) return null;
  const addr = await Address.findOne({ userId, isDeleted: false })
    .sort({ isDefault: -1, updatedAt: -1 })
    .lean()
    .catch(() => null);
  if (!addr?.state) return null;
  return {
    line1: addr.line1 ?? null,
    line2: addr.line2 ?? null,
    city: addr.city ?? null,
    state: addr.state,
    pincode: addr.pincode ?? null,
  };
};

const hasAddress = (a) => Boolean(a && (a.state || a.line1 || a.city || a.pincode));

export const createRequest = async (fields, { source = "app", by = "customer", legacy = null, extra = {} } = {}) => {
  const items = fields.items ?? [];
  const billingAddress = hasAddress(fields.billing?.address)
    ? fields.billing.address
    : ((await savedBillingAddress(fields.userId)) ?? {});
  const doc = new BulkInquiry({
    requestNumber: await nextRequestNumber(),
    userId: fields.userId ?? null,
    source,
    businessName: fields.businessName,
    contactName: fields.contactName ?? null,
    email: fields.email ?? null,
    phone: fields.phone ?? null,
    items,
    notes: fields.notes ?? null,
    billing: {
      businessName: fields.billing?.businessName ?? fields.businessName,
      contactName: fields.billing?.contactName ?? fields.contactName ?? null,
      email: fields.billing?.email ?? fields.email ?? null,
      phone: fields.billing?.phone ?? fields.phone ?? null,
      gstin: fields.billing?.gstin ?? null,
      address: billingAddress,
    },
    status: "received",
    ...legacyFields({ ...fields, items }),
    ...(legacy ?? {}),
    ...extra,
  });
  pushEvent(doc, "received", source === "admin" ? "Created by the store" : "Request received", { by });
  await doc.save();
  return doc;
};

/** Alerts for a request the customer sent: admin bell, store inbox, Slack, customer push. */
const announceNewRequest = (doc) => {
  const d = plain(doc);
  createAdminNotification({
    type: "order",
    title: `New bulk request ${d.requestNumber} — ${d.businessName}`,
    message: d.productsNeeded ?? "",
    link: `/bulk-orders/${d._id}`,
    dedupeKey: `bulk-request-${d._id}`,
    meta: { bulkRequestId: d._id },
  }).catch((err) => logger.warn({ err, requestId: d._id }, "bulk request admin alert failed"));

  notifyCustomer(d, {
    title: "Bulk request received",
    body: `Bulk request ${d.requestNumber} received — we'll send you a quote soon.`,
  });

  Promise.resolve()
    .then(() =>
      notifySlack(`New bulk request ${d.requestNumber} from ${d.businessName}`, [
        { type: "section", text: { type: "mrkdwn", text: `*${d.businessName}* (${d.contactName ?? "—"})` } },
        { type: "section", text: { type: "mrkdwn", text: d.productsNeeded ?? "—" } },
        { type: "context", elements: [{ type: "mrkdwn", text: `Phone: ${d.phone ?? "—"} · Email: ${d.email ?? "—"}` }] },
      ]),
    )
    .catch(() => {});

  getStoreSettings()
    .then(({ general }) =>
      general?.storeEmail
        ? sendMail({
            to: general.storeEmail,
            ...bulkInquiryAlert({
              name: d.contactName ?? d.businessName,
              institution: d.businessName,
              quantity: d.quantity,
              requiredBy: d.requiredBy,
              phone: d.phone,
              email: d.email,
              productsNeeded: d.productsNeeded ?? "",
            }),
          })
        : null,
    )
    .catch(() => {});
};

// ---------------------------------------------------------------------------
// Customer API
// ---------------------------------------------------------------------------

export const createForCustomer = async (user, body) => {
  const items = await buildItems(body.items, { userId: user.id ?? user._id });
  const doc = await createRequest({
    userId: user.id ?? user._id,
    businessName: body.businessName,
    contactName: user.name ?? null,
    email: body.email,
    phone: body.phone ?? null,
    items,
    notes: body.notes ?? null,
  });
  announceNewRequest(doc);
  return toCustomerView(doc);
};

export const listMine = async (userId) => {
  const docs = await BulkInquiry.find({ userId }).sort({ createdAt: -1 }).limit(100).lean();
  return { data: docs.map(toCustomerView) };
};

const findMine = async (userId, id) => {
  const doc = await BulkInquiry.findOne({ _id: id, userId }).lean();
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Bulk request not found");
  return doc;
};

export const getMine = async (userId, id) => toCustomerView(await findMine(userId, id));

export const myInvoiceUrl = async (userId, id) => {
  const doc = await findMine(userId, id);
  if (!doc.invoice?.number || normalizeStatus(doc.status) === "cancelled") throw ApiError.notFound("NO_INVOICE", "No invoice has been issued for this request yet");
  return { url: await shortLivedInvoiceUrl(doc) };
};

/**
 * Public signed link. Resolves only the request the token was issued for, and
 * only its current invoice revision; anything else is a plain 404.
 */
export const publicInvoice = async (token) => {
  const claims = verifyInvoiceToken(token);
  const notFound = () => ApiError.notFound("NOT_FOUND", "This invoice link is invalid or has expired");
  if (!claims) throw notFound();
  const doc = await BulkInquiry.findById(claims.requestId).lean();
  if (
    !doc ||
    doc._id !== claims.requestId ||
    !doc.invoice?.number ||
    doc.invoice.revision !== claims.revision ||
    normalizeStatus(doc.status) === "cancelled"
  ) {
    throw notFound();
  }
  return resolvePublicInvoice(doc);
};

// ---------------------------------------------------------------------------
// Legacy POST /v1/bulk-inquiries (Play Store app before bulk requests)
// ---------------------------------------------------------------------------

export const createFromLegacyInquiry = async (body, user = null) => {
  const businessName = (body.institution || body.name).trim();
  const qty = Math.min(100_000, Math.max(1, Number.parseInt(body.quantity, 10) || 1));
  const items = [{ kind: "custom", categoryId: null, customName: body.productsNeeded.trim().slice(0, 120), qty }];
  const doc = await createRequest(
    {
      userId: user?.id ?? null,
      businessName,
      contactName: body.name,
      email: body.email ?? null,
      phone: body.phone,
      items,
      notes: body.notes ?? null,
    },
    {
      legacy: {
        name: body.name,
        institution: body.institution ?? null,
        productsNeeded: body.productsNeeded,
        quantity: body.quantity ?? null,
        requiredBy: body.requiredBy ?? null,
      },
    },
  );
  announceNewRequest(doc);
  return doc;
};

/** What the old app's status chip understands. */
const LEGACY_VIEW_STATUS = {
  received: "received",
  in_review: "contacted",
  quoted: "quoted",
  invoiced: "quoted",
  paid: "quoted",
  completed: "closed",
  cancelled: "closed",
};

export const legacyMine = async (userId) => {
  const docs = await BulkInquiry.find({ userId }).sort({ createdAt: -1 }).limit(100).lean();
  return {
    data: docs.map((d) => ({
      id: d._id,
      productsNeeded: d.productsNeeded,
      quantity: d.quantity,
      status: LEGACY_VIEW_STATUS[normalizeStatus(d.status)],
      requiredBy: d.requiredBy,
      createdAt: d.createdAt,
    })),
  };
};
