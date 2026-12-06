import { createHmac, timingSafeEqual } from "node:crypto";
import env from "../../config/env.js";
import logger from "../../config/logger.js";
import { uploadPrivateBuffer, presignGet, getPrivateObjectBuffer } from "../../services/s3.service.js";
import {
  buildInvoiceHtml,
  formatDate,
  fyYearFor,
  generateInvoicePdf,
  invoiceFilename,
  loadInvoiceSettings,
  nextBulkInvoiceNumber,
} from "../order/invoice.service.js";
import { quoteAsOrderLike } from "./bulkRequest.quote.js";
import { PAYMENT_METHOD_LABELS, PAYMENT_STATUS_LABELS } from "./bulkRequest.constants.js";

/**
 * The bulk request's tax invoice — a variant of the order invoice, drawn by the
 * same PDF / HTML renderers from the saved quote (src/modules/order/invoice.*).
 *
 * Number: "CM/BLK/<FY>/NNNNNN" from its own counter, assigned ONCE per request.
 * Regenerating after an edit bumps `invoice.revision` and keeps the number.
 */

/** The order-shaped object the invoice renderers draw a bulk request from. */
export const invoiceOrderFor = (doc) => {
  const b = doc.billing ?? {};
  const a = b.address ?? {};
  const businessName = b.businessName || doc.businessName || doc.institution || doc.name || "—";
  const contact = b.contactName || doc.contactName || null;
  const pay = doc.payment ?? {};
  const order = quoteAsOrderLike(doc.quote, a.state);
  return {
    ...order,
    _id: doc._id,
    // orderType "bulk" prints the BULK ORDER tag and the Place of Supply state code.
    orderType: "bulk",
    bulkRequest: true,
    orderNumber: doc.requestNumber,
    createdAt: doc.createdAt,
    address: {
      name: businessName,
      // Second line under the bold name in BILL TO.
      businessName: contact && contact !== businessName ? `Attn: ${contact}` : null,
      line1: a.line1 || null,
      line2: a.line2 || null,
      city: a.city || null,
      state: a.state || null,
      pincode: a.pincode || null,
      phone: b.phone || doc.phone || null,
      gstin: b.gstin || null,
    },
    payment: { status: pay.status ?? "unpaid", amountPaid: pay.amountPaid ?? 0 },
    invoice: { number: doc.invoice?.number ?? null, issuedAt: doc.invoice?.issuedAt ?? null },
    invoiceMetaRows: [
      ["Request No", doc.requestNumber ?? doc._id],
      ["Request Date", formatDate(doc.createdAt)],
    ],
    invoicePaymentRows: [
      ["Method", pay.method ? PAYMENT_METHOD_LABELS[pay.method] ?? pay.method : "—"],
      ["Status", PAYMENT_STATUS_LABELS[pay.status] ?? "Unpaid"],
      ["Reference", pay.reference || "—"],
      ["Paid On", pay.paidAt ? formatDate(pay.paidAt) : "—"],
    ],
    invoiceNotes: doc.quote?.notes || null,
  };
};

const plain = (doc) => (doc?.toObject ? doc.toObject() : doc);

/** Private object key; one object per revision so a sent link never changes underneath. */
export const bulkInvoiceKey = (fyYear, requestId, revision) => `invoices/bulk/${fyYear}/${requestId}-r${revision}.pdf`;

/**
 * Issue (or re-issue) the invoice from the saved quote. Mutates `doc.invoice`
 * (caller saves). Returns `{ buffer, warnings }`.
 */
export const issueBulkInvoice = async (doc) => {
  const prev = plain(doc).invoice ?? null;
  const now = new Date();
  const fyYear = prev?.fyYear ?? fyYearFor(prev?.issuedAt ?? now);
  const number = prev?.number ?? (await nextBulkInvoiceNumber(fyYear));
  const revision = (prev?.revision ?? 0) + 1;

  doc.invoice = {
    number,
    revision,
    fyYear,
    issuedAt: now,
    total: doc.quote.total,
    key: null,
    // A new revision has not been sent yet.
    sentAt: null,
    sentVia: [],
  };

  const settings = await loadInvoiceSettings();
  const warnings = [];
  if (!settings?.tax?.gstNumber) warnings.push("SELLER_GSTIN_MISSING");
  const buffer = await generateInvoicePdf(invoiceOrderFor(plain(doc)), settings, {});

  const key = bulkInvoiceKey(fyYear, doc._id, revision);
  try {
    await uploadPrivateBuffer({ key, body: buffer, contentType: "application/pdf" });
    doc.invoice.key = key;
  } catch (err) {
    warnings.push("INVOICE_STORAGE_UNAVAILABLE");
    logger.error({ err, requestId: doc._id, invoiceNumber: number }, "bulk invoice upload failed; it will be rendered on demand");
  }
  return { buffer, warnings };
};

/** The issued PDF's bytes: the stored copy, else rendered from the saved quote. */
export const bulkInvoicePdf = async (doc) => {
  const d = plain(doc);
  const filename = invoiceFilename(d.invoice.number);
  if (d.invoice.key) {
    try {
      return { bytes: await getPrivateObjectBuffer(d.invoice.key), filename };
    } catch (err) {
      logger.warn({ err, requestId: d._id }, "stored bulk invoice unreadable; rendering it again");
    }
  }
  const bytes = await generateInvoicePdf(invoiceOrderFor(d), await loadInvoiceSettings(), {});
  return { bytes, filename };
};

/** HTML invoice (admin preview / email body). Works before issue too, as a draft. */
export const bulkInvoiceHtml = (doc, { email = false, intro } = {}) => {
  const order = invoiceOrderFor(plain(doc));
  if (!order.invoice.number) order.invoice = { number: "DRAFT (not issued)", issuedAt: new Date() };
  return buildInvoiceHtml(order, { email, intro });
};

// ---------------------------------------------------------------------------
// Signed invoice links (email / WhatsApp)
// ---------------------------------------------------------------------------

export const INVOICE_LINK_TTL_SECONDS = 30 * 24 * 60 * 60;

const b64url = (s) => Buffer.from(s).toString("base64url");
const sign = (payload) => createHmac("sha256", env.JWT_SECRET).update(`bulk-invoice:${payload}`).digest("base64url");

/**
 * Token binding ONE request + ONE invoice revision + an expiry:
 * base64url("<requestId>.<revision>.<expEpochSeconds>") + "." + HMAC-SHA256(JWT_SECRET).
 */
export const signInvoiceToken = (requestId, revision, { ttlSeconds = INVOICE_LINK_TTL_SECONDS, now = Date.now() } = {}) => {
  const exp = Math.floor(now / 1000) + ttlSeconds;
  const payload = `${requestId}.${revision}.${exp}`;
  return `${b64url(payload)}.${sign(payload)}`;
};

/** `{ requestId, revision }` for a valid, unexpired token; otherwise null. */
export const verifyInvoiceToken = (token, { now = Date.now() } = {}) => {
  if (typeof token !== "string" || token.length > 512) return null;
  const [encoded, sig, extra] = token.split(".");
  if (!encoded || !sig || extra !== undefined) return null;
  let payload;
  try {
    payload = Buffer.from(encoded, "base64url").toString("utf8");
  } catch {
    return null;
  }
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null;
  const parts = payload.split(".");
  if (parts.length < 3) return null;
  const exp = Number(parts.pop());
  const revision = Number(parts.pop());
  const requestId = parts.join(".");
  if (!requestId || !Number.isInteger(revision) || !Number.isFinite(exp)) return null;
  if (exp * 1000 <= now) return null;
  return { requestId, revision };
};

const apiOrigin = () => (env.PUBLIC_API_URL ? env.PUBLIC_API_URL.replace(/\/+$/, "") : new URL(env.EMAIL_LOGO_URL).origin);

/** Absolute public link to a request's current invoice. */
export const invoiceLinkFor = (doc, opts) => {
  const d = plain(doc);
  return `${apiOrigin()}${env.API_PREFIX}/bulk-requests/invoice-link/${signInvoiceToken(d._id, d.invoice.revision, opts)}`;
};

/** Short-lived direct link for the app: presigned storage URL, else a 15-minute signed link. */
export const shortLivedInvoiceUrl = async (doc) => {
  const d = plain(doc);
  if (d.invoice.key) {
    try {
      return await presignGet({ key: d.invoice.key, expiresIn: 600 });
    } catch (err) {
      logger.warn({ err, requestId: d._id }, "could not presign the bulk invoice; using a signed link");
    }
  }
  return invoiceLinkFor(d, { ttlSeconds: 15 * 60 });
};

/** Where a valid public invoice link goes: a presigned URL to redirect to, or bytes to stream. */
export const resolvePublicInvoice = async (doc) => {
  const d = plain(doc);
  if (d.invoice.key) {
    try {
      return { redirect: await presignGet({ key: d.invoice.key, expiresIn: 300 }) };
    } catch {
      // fall through to rendering
    }
  }
  return bulkInvoicePdf(d);
};
