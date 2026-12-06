import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";
import PDFDocument from "pdfkit";
import logger from "../../config/logger.js";
import { uploadPrivateBuffer, presignGet, getPrivateObjectBuffer } from "../../services/s3.service.js";
import Settings, { DEFAULT_SETTINGS } from "../admin/models/settings.model.js";
import Product from "../product/product.model.js";
import { isHomeState } from "../admin/settings/storeSettings.js";
import Counter from "./counter.model.js";
import User from "../user/user.model.js";
import { sendMail } from "../../services/mail.service.js";
import { renderInvoiceHtml } from "./invoice.template.js";
import { invoiceDeliveryLabel, invoiceDiscountLabel, placeOfSupply } from "./invoice.labels.js";

/**
 * Tax invoice PDF generation.
 *
 * The visual specification is `docs/invoice/Carnet_MMM_Invoice_Template.pdf`.
 * That file is a reference for humans and is NEVER read at runtime — this module
 * draws the document programmatically. Any change to the template must be
 * mirrored here by hand, and vice versa.
 */

// ---------------------------------------------------------------------------
// Assets
//
// Resolved from import.meta.url, not __dirname (this is ESM) and not a path
// relative to process.cwd(). Railway starts the app as `node src/server.js` from
// the repo root while `scripts/preview-invoice.js` may run from anywhere; only
// a module-relative path is correct in both.
// ---------------------------------------------------------------------------
const ASSETS = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "assets");
const FONT_REGULAR = path.join(ASSETS, "fonts", "Poppins-Regular.ttf");
const FONT_SEMIBOLD = path.join(ASSETS, "fonts", "Poppins-SemiBold.ttf");
const LOGO = path.join(ASSETS, "invoice", "logo_cm.png");

/**
 * The complete palette. No hex value may appear anywhere else in the codebase.
 */
export const COLOURS = {
  navy: "#1C2951",
  gold: "#E8A020",
  cream: "#FFF3D6",
  grey: "#F5F3EF",
  text: "#1A1A2E",
  sub: "#4F5369",
  divider: "#E8E9ED",
  muted: "#9298A8",
  white: "#FFFFFF",
};
const C = COLOURS;

// Poppins only. Two weights, no italic anywhere in this document.
const P = "P";
const PB = "PB";

// A4 in points, 36 pt margins → 523 pt of content from x=36 to x=559.
const PAGE_W = 595.28;
const PAGE_H = 841.89;
const MARGIN = 36;
const X0 = MARGIN;
const X1 = PAGE_W - MARGIN;
const CONTENT_W = X1 - X0;
const PAGE_BOTTOM = PAGE_H - MARGIN;

// Item table geometry, in points from the page's left edge.
const COLS = {
  sr: { x: 36, w: 28, align: "center", label: "#" },
  desc: { x: 64, w: 159, align: "left", label: "ITEM DESCRIPTION" },
  hsn: { x: 223, w: 45, align: "center", label: "HSN" },
  qty: { x: 268, w: 32, align: "center", label: "QTY" },
  rate: { x: 300, w: 54, align: "right", label: "RATE" },
  disc: { x: 354, w: 45, align: "right", label: "DISC." },
  taxable: { x: 399, w: 56, align: "right", label: "TAXABLE" },
  gst: { x: 455, w: 35, align: "center", label: "GST%" },
  amount: { x: 490, w: 68, align: "right", label: "AMOUNT" },
};
const CELL_PAD = 3;
const ROW_MIN_H = 26;
const TABLE_HEADER_H = 18;

// Unverified defaults, pending confirmation from the store's accountant.
// Applied only when neither the order snapshot nor the product carries a value.
const FALLBACK_HSN = "4820"; // registers/account books/paper stationery
const FALLBACK_GST_RATE = 18;

// ---------------------------------------------------------------------------
// Money — integer paise everywhere
//
// Order documents store rupees as floats. Conversion happens exactly once, at
// this boundary, and every downstream operation is integer arithmetic. Summing
// or multiplying floats in a tax path produces totals that fail to reconcile at
// the paisa, and a tax invoice whose lines do not add up to its total is a
// rejected GST filing.
// ---------------------------------------------------------------------------

/** Rupees (float, from the DB) → integer paise. The only float→int crossing. */
export const toPaise = (rupees) => Math.round(Number(rupees ?? 0) * 100);

/** Integer paise → `₹1,00,000.00` with Indian digit grouping. */
export const formatINR = (paise) => {
  const n = Math.trunc(Math.abs(paise));
  const sign = paise < 0 ? "-" : "";
  const rupees = String(Math.trunc(n / 100));
  const fraction = String(n % 100).padStart(2, "0");

  // Indian grouping: last three digits, then pairs.
  let grouped;
  if (rupees.length <= 3) {
    grouped = rupees;
  } else {
    const last3 = rupees.slice(-3);
    const rest = rupees.slice(0, -3);
    grouped = `${rest.replace(/\B(?=(\d{2})+(?!\d))/g, ",")},${last3}`;
  }
  return `${sign}₹${grouped}.${fraction}`;
};

/** `19 Jul 2026`. */
export const formatDate = (d) => {
  if (!d) return "—";
  const date = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(date.getTime())) return "—";
  const months = [
    "Jan", "Feb", "Mar", "Apr", "May", "Jun",
    "Jul", "Aug", "Sep", "Oct", "Nov", "Dec",
  ];
  return `${String(date.getDate()).padStart(2, "0")} ${months[date.getMonth()]} ${date.getFullYear()}`;
};

const ONES = [
  "", "One", "Two", "Three", "Four", "Five", "Six", "Seven", "Eight", "Nine",
  "Ten", "Eleven", "Twelve", "Thirteen", "Fourteen", "Fifteen", "Sixteen",
  "Seventeen", "Eighteen", "Nineteen",
];
const TENS = ["", "", "Twenty", "Thirty", "Forty", "Fifty", "Sixty", "Seventy", "Eighty", "Ninety"];

const twoDigits = (n) => (n < 20 ? ONES[n] : `${TENS[Math.floor(n / 10)]}${n % 10 ? ` ${ONES[n % 10]}` : ""}`);

const threeDigits = (n) => {
  const parts = [];
  if (n >= 100) parts.push(`${ONES[Math.floor(n / 100)]} Hundred`);
  const rem = n % 100;
  if (rem) parts.push(twoDigits(rem));
  return parts.join(" ");
};

/** Indian numbering — Thousand / Lakh / Crore. Title case, suffixed ` Only`. */
export const amountInWords = (paise) => {
  const total = Math.trunc(Math.abs(paise));
  const rupees = Math.trunc(total / 100);
  const fraction = total % 100;

  const words = (n) => {
    if (n === 0) return "Zero";
    const parts = [];
    const crore = Math.floor(n / 10000000);
    const lakh = Math.floor((n % 10000000) / 100000);
    const thousand = Math.floor((n % 100000) / 1000);
    const rest = n % 1000;
    if (crore) parts.push(`${words(crore)} Crore`);
    if (lakh) parts.push(`${threeDigits(lakh)} Lakh`);
    if (thousand) parts.push(`${threeDigits(thousand)} Thousand`);
    if (rest) parts.push(threeDigits(rest));
    return parts.join(" ");
  };

  const head = `Rupees ${words(rupees)}`;
  return fraction ? `${head} and ${twoDigits(fraction)} Paise Only` : `${head} Only`;
};

/** Indian financial year for a date — 1 April to 31 March. `2026-27`. */
export const fyYearFor = (date = new Date()) => {
  const d = date instanceof Date ? date : new Date(date);
  const year = d.getFullYear();
  const startYear = d.getMonth() >= 3 ? year : year - 1; // month 3 === April
  return `${startYear}-${String((startYear + 1) % 100).padStart(2, "0")}`;
};

/**
 * Allocate the next invoice number for a financial year.
 *
 * Atomic `$inc` on a single counter document. Gaps are acceptable (a failed
 * generation burns a number); duplicates are not, since the number identifies a
 * legal document. Never derive this from `countDocuments()` — two concurrent
 * requests can read the same count before either writes.
 */
export const nextInvoiceNumber = async (fyYear) => {
  const doc = await Counter.findOneAndUpdate(
    { _id: `invoice:${fyYear}` },
    { $inc: { seq: 1 } },
    { upsert: true, new: true },
  );
  return `CM/${fyYear}/${String(doc.seq).padStart(6, "0")}`;
};

/**
 * Next number in the BULK invoice series, "CM/BLK/2026-27/000001". Its own
 * counter per financial year, so bulk invoices never consume (or collide with)
 * numbers from the order series. Same atomic $inc as nextInvoiceNumber.
 */
export const nextBulkInvoiceNumber = async (fyYear) => {
  const doc = await Counter.findOneAndUpdate(
    { _id: `invoice-bulk:${fyYear}` },
    { $inc: { seq: 1 } },
    { upsert: true, new: true },
  );
  return `CM/BLK/${fyYear}/${String(doc.seq).padStart(6, "0")}`;
};

// ---------------------------------------------------------------------------
// Tax
// ---------------------------------------------------------------------------

const resolveGstRate = (item, product, settings) => {
  // Fallback chain: order snapshot → live product → store default. The snapshot
  // wins because an invoice must show the rate that applied on the order date.
  if (item?.gstRate != null) return Number(item.gstRate);
  if (product?.gstRate != null) return Number(product.gstRate);
  const configured = settings?.tax?.defaultGstRate;
  if (configured != null) return Number(configured);
  // Unverified default, pending confirmation from the store's accountant.
  return FALLBACK_GST_RATE;
};

const resolveHsn = (item, product) => {
  if (item?.hsnCode) return String(item.hsnCode);
  if (product?.hsnCode) return String(product.hsnCode);
  // Unverified default, pending confirmation from the store's accountant.
  return FALLBACK_HSN;
};

// Place of business is Settings → Tax → homeState; intra-state supply splits CGST/SGST.
const isIntraState = (order, settings) => isHomeState(order?.address?.state, settings?.tax);

/**
 * Apportion a discount across lines by value, using largest-remainder so the
 * shares sum to the discount exactly. Plain rounding per line loses or gains
 * paise and breaks reconciliation.
 */
const apportion = (totalPaise, weights) => {
  const sum = weights.reduce((a, b) => a + b, 0);
  if (sum <= 0 || totalPaise <= 0) return weights.map(() => 0);

  const exact = weights.map((w) => (totalPaise * w) / sum);
  const floors = exact.map((v) => Math.floor(v));
  let remainder = totalPaise - floors.reduce((a, b) => a + b, 0);

  const order = exact
    .map((v, i) => ({ i, frac: v - Math.floor(v) }))
    .sort((a, b) => b.frac - a.frac);

  const out = floors.slice();
  for (let k = 0; k < order.length && remainder > 0; k += 1) {
    out[order[k].i] += 1;
    remainder -= 1;
  }
  return out;
};

/**
 * Compute per-line and total tax, entirely in integer paise.
 *
 * Prices are GST-INCLUSIVE. This is forced by the order schema: `total` is
 * `subtotal + delivery - discount`, with no tax term added anywhere. So the tax
 * is extracted from the line value rather than added to it —
 * `taxable = gross × 100 / (100 + rate)` — which is also standard Indian retail
 * MRP practice. Extracting per line keeps `taxable + tax === gross` exact.
 *
 * Intra-state (home state, default Gujarat) supply splits the rate into equal CGST and SGST halves;
 * inter-state applies the whole rate as IGST.
 */
export const computeTax = (order, productMap = {}, settings = {}) => {
  const items = order.items ?? [];
  const intra = isIntraState(order, settings);

  const linePaise = items.map((it) => toPaise(it.lineTotal));
  const subtotalPaise = linePaise.reduce((a, b) => a + b, 0);
  const discountPaise = toPaise(order.discount);
  const deliveryPaise = toPaise(order.delivery);
  const shares = apportion(discountPaise, linePaise);

  const lines = items.map((it, i) => {
    const product = productMap[it.productId];
    const rate = resolveGstRate(it, product, settings);
    const gross = linePaise[i] - shares[i]; // value after discount, tax-inclusive
    // LINE PRICES ARE GST-INCLUSIVE. Tax is EXTRACTED from the line value, never
    // added on top — MRP is inclusive of all taxes under Legal Metrology, and the
    // order schema has no tax term. Confirm with the store's accountant alongside
    // the HSN and rate fallbacks above.
    const taxable = Math.round((gross * 100) / (100 + rate));
    const tax = gross - taxable;
    const cgst = intra ? Math.floor(tax / 2) : 0;
    const sgst = intra ? tax - cgst : 0;
    const igst = intra ? 0 : tax;

    return {
      sr: i + 1,
      name: it.name,
      variantLabel: it.variantLabel ?? null,
      sku: it.sku ?? product?.sku ?? null,
      hsn: resolveHsn(it, product),
      qty: it.qty,
      ratePaise: toPaise(it.unitPrice),
      discountPaise: shares[i],
      taxablePaise: taxable,
      gstRate: rate,
      taxPaise: tax,
      cgstPaise: cgst,
      sgstPaise: sgst,
      igstPaise: igst,
      amountPaise: gross,
    };
  });

  const sum = (key) => lines.reduce((a, l) => a + l[key], 0);
  const taxableTotal = sum("taxablePaise");
  const cgstTotal = sum("cgstPaise");
  const sgstTotal = sum("sgstPaise");
  const igstTotal = sum("igstPaise");
  const taxTotal = cgstTotal + sgstTotal + igstTotal;
  const netPaise = subtotalPaise - discountPaise;

  const orderTotalPaise = toPaise(order.total);
  const roundOffPaise = orderTotalPaise - (netPaise + deliveryPaise);

  // "partial" only exists on bulk requests, whose payment the admin records by hand.
  const paidPaise =
    order.payment?.status === "paid"
      ? orderTotalPaise
      : order.payment?.status === "partial"
        ? Math.min(orderTotalPaise, Math.max(0, toPaise(order.payment.amountPaid)))
        : 0;
  const balancePaise = orderTotalPaise - paidPaise;

  const rates = [...new Set(lines.map((l) => l.gstRate))];

  return {
    intra,
    lines,
    subtotalPaise,
    discountPaise,
    taxableTotal,
    cgstTotal,
    sgstTotal,
    igstTotal,
    taxTotal,
    deliveryPaise,
    roundOffPaise,
    grandTotalPaise: orderTotalPaise,
    paidPaise,
    balancePaise,
    // A single rate lets the summary print "CGST @ 9%"; mixed rates cannot be
    // labelled with one number, so the rate is dropped from the label.
    uniformRate: rates.length === 1 ? rates[0] : null,
  };
};

/**
 * Throw unless the document reconciles to the paisa.
 *
 * Emitting a mathematically inconsistent tax invoice is worse than emitting
 * none: it is a legal document, it gets filed, and correcting it after issue
 * requires a credit note.
 */
const assertReconciles = (f) => {
  const net = f.subtotalPaise - f.discountPaise;
  if (f.taxableTotal + f.taxTotal !== net) {
    throw new Error(
      `Invoice does not reconcile: taxable ${f.taxableTotal} + tax ${f.taxTotal} ` +
        `!== net ${net} (subtotal ${f.subtotalPaise} - discount ${f.discountPaise})`,
    );
  }
  // Round Off exists to absorb sub-rupee drift between the stored float total
  // and the recomputed integer components. Anything larger is a real mismatch.
  if (Math.abs(f.roundOffPaise) > 100) {
    throw new Error(
      `Invoice does not reconcile: round-off ${f.roundOffPaise} paise exceeds ₹1. ` +
        `Components (${net} + ${f.deliveryPaise}) do not match order total ${f.grandTotalPaise}`,
    );
  }
};

// ---------------------------------------------------------------------------
// Drawing helpers
// ---------------------------------------------------------------------------

const text = (doc, str, x, y, opts = {}) => {
  doc.text(str ?? "", x, y, { lineBreak: false, ...opts });
};

const cell = (doc, str, col, y, opts = {}) => {
  doc.text(str ?? "", col.x + CELL_PAD, y, {
    width: col.w - CELL_PAD * 2,
    align: col.align,
    lineBreak: false,
    ...opts,
  });
};

const hLine = (doc, y, colour, width) => {
  doc.save().lineWidth(width).strokeColor(colour).moveTo(X0, y).lineTo(X1, y).stroke().restore();
};

// ---------------------------------------------------------------------------
// Sections
// ---------------------------------------------------------------------------

const drawHeader = (doc, order, settings, meta) => {
  const g = settings.general ?? {};
  const tax = settings.tax ?? {};

  doc.image(LOGO, X0, MARGIN, { width: 46, height: 46 });

  // Wordmark: "Carnet" navy + " MMM" gold, one line, two tones.
  const sellerX = 90;
  doc.font(PB).fontSize(13).fillColor(C.navy);
  doc.text("Carnet", sellerX, MARGIN + 1, { continued: true, lineBreak: false });
  doc.font(P).fillColor(C.gold).text(" MMM", { lineBreak: false });

  // Legal entity — must match the GSTIN registration; not the same as the brand.
  let y = MARGIN + 20;
  doc.font(PB).fontSize(7.5).fillColor(C.gold);
  text(doc, g.legalName ?? g.storeName ?? "", sellerX, y);
  y += 10;

  doc.font(P).fontSize(7.5).fillColor(C.sub);
  const addressLines =
    Array.isArray(g.addressLines) && g.addressLines.length
      ? g.addressLines
      : [g.storeAddress].filter(Boolean); // fall back to the single-line address
  for (const line of addressLines) {
    text(doc, line, sellerX, y);
    y += 9;
  }
  // Omit the GSTIN row entirely when unset — never print a blank label.
  if (tax.gstNumber) {
    text(doc, `GSTIN: ${tax.gstNumber}   |   Phone: ${g.storePhone ?? ""}`, sellerX, y);
  } else {
    text(doc, `Phone: ${g.storePhone ?? ""}`, sellerX, y);
  }
  y += 9;
  text(doc, `Email: ${g.storeEmail ?? ""}`, sellerX, y);
  const sellerBottom = y + 9;

  // Invoice meta, right-aligned to x=559.
  const metaW = 200;
  const metaX = X1 - metaW;
  doc.font(PB).fontSize(14).fillColor(C.navy);
  text(doc, meta.title, metaX, MARGIN, { width: metaW, align: "right" });

  let my = MARGIN + 20;
  if (order.orderType === "bulk") {
    doc.font(PB).fontSize(8).fillColor(C.navy);
    text(doc, "BULK ORDER", metaX, my, { width: metaW, align: "right" });
    my += 12;
  }
  // A bulk request supplies its own rows (Request No / Request Date).
  const rows = order.invoiceMetaRows
    ? [["Invoice No", meta.number], ["Invoice Date", formatDate(meta.issuedAt)], ...order.invoiceMetaRows]
    : [
        ["Invoice No", meta.number],
        ["Invoice Date", formatDate(meta.issuedAt)],
        ["Order ID", order.orderNumber ?? order._id],
        ["Order Date", formatDate(order.placedAt ?? order.createdAt)],
      ];
  // AWB is absent until the order ships.
  if (order.awb) rows.push(["AWB No", order.awb]);

  for (const [label, value] of rows) {
    doc.font(P).fontSize(8).fillColor(C.sub);
    text(doc, `${label}:`, metaX, my, { width: 78, align: "right" });
    doc.font(PB).fontSize(8).fillColor(C.text);
    text(doc, String(value ?? "—"), metaX + 82, my, { width: metaW - 82, align: "right" });
    my += 11;
  }

  const ruleY = Math.max(sellerBottom, my, MARGIN + 46) + 14;
  hLine(doc, ruleY, C.gold, 1.5);
  return ruleY + 14;
};

const addressBlockLines = (addr) => {
  const lines = [];
  if (addr.line1) lines.push(addr.line1);
  if (addr.line2) lines.push(addr.line2);
  if (addr.landmark) lines.push(addr.landmark);
  const cityLine = [addr.city, addr.pincode].filter(Boolean).join(" – ");
  const region = [cityLine, addr.state].filter(Boolean).join(", ");
  if (region) lines.push(region);
  if (addr.phone) lines.push(`Phone: ${addr.phone}`);
  return lines;
};

const drawParties = (doc, order, startY) => {
  const addr = order.address ?? {};
  const colW = CONTENT_W / 2; // 261.5 pt each
  const gap = 10;
  const leftX = X0;
  const rightX = X0 + colW;

  // The schema carries a single address snapshot, so both columns render from
  // it. There is no separate billing address to diverge from.
  const baseLines = addressBlockLines(addr);
  const billLines = baseLines.slice();
  if (addr.businessName) billLines.unshift(addr.businessName);
  // B2B buyer GSTIN — rendered only when present, row omitted otherwise.
  if (addr.gstin) billLines.push(`GSTIN: ${addr.gstin}`);

  const shipLines = baseLines.slice();
  if (addr.state) shipLines.push(`Place of Supply: ${placeOfSupply(order)}`);

  const lineOpts = { width: colW - gap / 2 - 16 };
  doc.font(P).fontSize(8);
  const linesHeight = (lines) => lines.reduce((h, line) => h + doc.heightOfString(line, lineOpts), 0);
  const bodyH = 12 + Math.max(linesHeight(billLines), linesHeight(shipLines)) + 10;

  const drawColumn = (x, label, lines) => {
    doc.save().rect(x, startY, colW - gap / 2, 16).fill(C.navy).restore();
    doc.font(PB).fontSize(8).fillColor(C.white);
    text(doc, label, x + 8, startY + 4.5);

    doc.save().rect(x, startY + 16, colW - gap / 2, bodyH).fill(C.grey).restore();
    let y = startY + 16 + 6;
    doc.font(PB).fontSize(9).fillColor(C.text);
    text(doc, addr.name ?? "—", x + 8, y);
    y += 12;
    doc.font(P).fontSize(8).fillColor(C.sub);
    for (const line of lines) {
      doc.text(line, x + 8, y, lineOpts);
      y = doc.y;
    }
  };

  drawColumn(leftX, "BILL TO", billLines);
  drawColumn(rightX + gap / 2, "SHIP TO", shipLines);

  return startY + 16 + bodyH + 14;
};

const drawItemsHeader = (doc, y) => {
  doc.save().rect(X0, y, CONTENT_W, TABLE_HEADER_H).fill(C.navy).restore();
  doc.font(PB).fontSize(7.5).fillColor(C.white);
  for (const col of Object.values(COLS)) {
    cell(doc, col.label, col, y + 5.5);
  }
  return y + TABLE_HEADER_H;
};

const itemRowHeight = (doc, line) => {
  doc.font(PB).fontSize(8);
  const nameH = doc.heightOfString(line.name ?? "", { width: COLS.desc.w - CELL_PAD * 2 });
  // Sub-line is "{variant} · SKU: {sku}" — either part omitted when null.
  const parts = [];
  if (line.variantLabel) parts.push(line.variantLabel);
  if (line.sku) parts.push(`SKU: ${line.sku}`);
  let subH = 0;
  if (parts.length) {
    doc.font(P).fontSize(6.5);
    subH = doc.heightOfString(parts.join(" · "), { width: COLS.desc.w - CELL_PAD * 2 }) + 1;
  }
  return Math.max(ROW_MIN_H, nameH + subH + 10);
};

const drawItemRow = (doc, line, y, rowH) => {
  doc.font(PB).fontSize(8).fillColor(C.text);
  doc.text(line.name ?? "", COLS.desc.x + CELL_PAD, y + 5, {
    width: COLS.desc.w - CELL_PAD * 2,
  });

  const parts = [];
  if (line.variantLabel) parts.push(line.variantLabel);
  if (line.sku) parts.push(`SKU: ${line.sku}`);
  if (parts.length) {
    doc.font(P).fontSize(6.5).fillColor(C.sub);
    doc.text(parts.join(" · "), COLS.desc.x + CELL_PAD, doc.y + 1, {
      width: COLS.desc.w - CELL_PAD * 2,
    });
  }

  const mid = y + 6;
  doc.font(P).fontSize(8).fillColor(C.text);
  cell(doc, String(line.sr), COLS.sr, mid);
  cell(doc, line.hsn, COLS.hsn, mid);
  cell(doc, String(line.qty), COLS.qty, mid);
  cell(doc, formatINR(line.ratePaise), COLS.rate, mid);
  cell(doc, line.discountPaise ? `-${formatINR(line.discountPaise)}` : "—", COLS.disc, mid);
  cell(doc, formatINR(line.taxablePaise), COLS.taxable, mid);
  cell(doc, `${line.gstRate}%`, COLS.gst, mid);
  doc.font(PB).fontSize(8).fillColor(C.text);
  cell(doc, formatINR(line.amountPaise), COLS.amount, mid);

  hLine(doc, y + rowH, C.divider, 0.5);
};

const drawSummary = (doc, order, f, settings, startY) => {
  const leftX = X0;
  const leftW = 306;
  const rightX = 342;
  const rightW = 217;

  // Left: amount in words + payment details.
  let ly = startY;
  doc.font(PB).fontSize(7).fillColor(C.navy);
  text(doc, "AMOUNT IN WORDS", leftX, ly);
  ly += 10;
  doc.font(PB).fontSize(8).fillColor(C.text);
  doc.text(amountInWords(f.grandTotalPaise), leftX, ly, { width: leftW });
  ly = doc.y + 10;

  doc.font(PB).fontSize(7).fillColor(C.navy);
  text(doc, "PAYMENT DETAILS", leftX, ly);
  ly += 10;

  const pay = order.payment ?? {};
  const methodLabel = pay.method === "cod" ? "Cash on Delivery" : "Online Payment";
  const payRows = order.invoicePaymentRows ?? [
    ["Method", methodLabel],
    ["Status", pay.status ? pay.status[0].toUpperCase() + pay.status.slice(1) : "—"],
    ["Transaction ID", pay.razorpayPaymentId ?? "—"],
    ["Paid On", pay.paidAt ? formatDate(pay.paidAt) : "—"],
  ];
  for (const [label, value] of payRows) {
    doc.font(P).fontSize(8).fillColor(C.sub);
    text(doc, `${label}:`, leftX, ly, { width: 80 });
    doc.font(P).fontSize(8).fillColor(C.text);
    text(doc, String(value), leftX + 84, ly, { width: leftW - 84 });
    ly += 10;
  }

  // Right: totals. Rows that do not apply are suppressed entirely.
  const rateLabel = (portion) => {
    if (f.uniformRate == null) return "";
    const r = portion === "half" ? f.uniformRate / 2 : f.uniformRate;
    return ` @ ${r}%`;
  };

  const rows = [["Subtotal", formatINR(f.subtotalPaise)]];
  const discountLabel = invoiceDiscountLabel(order);
  if (discountLabel) rows.push([discountLabel, `- ${formatINR(f.discountPaise)}`]);
  rows.push(["Taxable Value", formatINR(f.taxableTotal)]);
  if (f.intra) {
    rows.push([`CGST${rateLabel("half")}`, formatINR(f.cgstTotal)]);
    rows.push([`SGST${rateLabel("half")}`, formatINR(f.sgstTotal)]);
  } else {
    rows.push([`IGST${rateLabel("full")}`, formatINR(f.igstTotal)]);
  }
  if (f.deliveryPaise || order.orderType === "bulk") rows.push([invoiceDeliveryLabel(order), formatINR(f.deliveryPaise)]);
  if (f.roundOffPaise) rows.push(["Round Off", formatINR(f.roundOffPaise)]);

  let ry = startY;
  for (const [label, value] of rows) {
    doc.font(P).fontSize(8).fillColor(C.sub);
    text(doc, label, rightX, ry, { width: rightW - 90 });
    doc.font(P).fontSize(8).fillColor(C.text);
    text(doc, value, rightX + rightW - 90, ry, { width: 90, align: "right" });
    ry += 12;
  }

  // Grand total — cream fill, gold border.
  ry += 2;
  const gtH = 20;
  doc.save().rect(rightX, ry, rightW, gtH).fill(C.cream).restore();
  doc.save().lineWidth(1).strokeColor(C.gold).rect(rightX, ry, rightW, gtH).stroke().restore();
  doc.font(PB).fontSize(9).fillColor(C.navy);
  text(doc, "GRAND TOTAL", rightX + 8, ry + 6);
  text(doc, formatINR(f.grandTotalPaise), rightX + rightW - 98, ry + 6, {
    width: 90,
    align: "right",
  });
  ry += gtH + 6;

  const tail = [["Amount Paid", formatINR(f.paidPaise)]];
  if (f.balancePaise > 0) tail.push(["Balance Due", formatINR(f.balancePaise)]);
  for (const [label, value] of tail) {
    doc.font(P).fontSize(8).fillColor(C.sub);
    text(doc, label, rightX, ry, { width: rightW - 90 });
    doc.font(P).fontSize(8).fillColor(C.text);
    text(doc, value, rightX + rightW - 90, ry, { width: 90, align: "right" });
    ry += 12;
  }

  return Math.max(ly, ry) + 10;
};

/** Free-text notes (bulk quotes), full width above the footer; own page if needed. */
const drawNotes = (doc, notes, startY, footerH) => {
  const opts = { width: CONTENT_W };
  doc.font(P).fontSize(7.5);
  const h = 12 + doc.heightOfString(notes, opts) + 10;
  let y = startY;
  if (y + h + footerH > PAGE_BOTTOM - 24) {
    doc.addPage();
    y = MARGIN;
  }
  doc.font(PB).fontSize(7).fillColor(C.navy);
  text(doc, "NOTES", X0, y);
  doc.font(P).fontSize(7.5).fillColor(C.sub);
  doc.text(notes, X0, y + 10, opts);
  return doc.y + 10;
};

// Wording copied verbatim from docs/invoice/Carnet_MMM_Invoice_Template.docx.
const TERMS = (supportPhone, supportEmail) => [
  "Goods once sold are accepted for return only within 7 days of delivery, unused and in original packaging.",
  "Returns are subject to inspection and approval as per the Carnet MMM return policy.",
  "This is a computer-generated invoice and does not require a physical signature.",
  "All disputes are subject to Godhra, Panchmahal jurisdiction only.",
  `For support contact ${supportPhone} or ${supportEmail}.`,
];

const drawFooter = (doc, settings, startY) => {
  const g = settings.general ?? {};
  hLine(doc, startY, C.divider, 0.5);
  const y = startY + 10;

  const leftW = 306;
  doc.font(PB).fontSize(7).fillColor(C.navy);
  text(doc, "TERMS & CONDITIONS", X0, y);

  let ty = y + 10;
  doc.font(P).fontSize(6.5).fillColor(C.sub);
  TERMS(g.storePhone ?? "—", g.storeEmail ?? "—").forEach((line, i) => {
    doc.text(`${i + 1}.  ${line}`, X0, ty, { width: leftW });
    ty = doc.y + 1;
  });

  // Signature block.
  const sigX = 342;
  const sigW = 217;
  doc.font(P).fontSize(7.5).fillColor(C.sub);
  text(doc, `For ${g.legalName ?? g.storeName ?? ""}`, sigX, y, { width: sigW });

  let sy = y + 12 + 20; // 20 pt of clear space for a physical signature
  if (g.authorisedSignatory) {
    doc.font(PB).fontSize(8).fillColor(C.text);
    text(doc, g.authorisedSignatory, sigX, sy, { width: sigW });
  }
  // When unset, the rule and caption still render — the terms already state the
  // invoice is computer-generated and needs no physical signature.
  sy += 12;
  doc
    .save()
    .lineWidth(0.5)
    .strokeColor(C.navy)
    .moveTo(sigX, sy)
    .lineTo(sigX + 120, sy)
    .stroke()
    .restore();
  doc.font(P).fontSize(7).fillColor(C.sub);
  text(doc, "Authorised Signatory", sigX, sy + 4, { width: sigW });

  return Math.max(ty, sy + 16);
};

/** `https://carnet-mmm-marketing.vercel.app/` → `carnet-mmm-marketing.vercel.app`. */
export const displayUrl = (url) => String(url ?? "").replace(/^https?:\/\//i, "").replace(/\/+$/, "");

/** Bottom strapline, on every page. The site URL is a live link in the PDF. */
export const straplineFor = (settings) => {
  const g = settings?.general ?? {};
  const site = displayUrl(g.website);
  // Brand is fixed, like the header wordmark — storeName is admin-editable free text.
  const parts = ["Carnet MMM", "Your Stationery, Delivered Smart."];
  if (site) parts.push(site);
  return { text: parts.join("  ·  "), url: g.website || null };
};

const stampPageFurniture = (doc, settings) => {
  const range = doc.bufferedPageRange();
  const total = range.count;
  const strap = straplineFor(settings);
  for (let i = 0; i < total; i += 1) {
    doc.switchToPage(range.start + i);
    doc.font(P).fontSize(6.5).fillColor(C.muted);
    doc.text(strap.text, X0, PAGE_BOTTOM - 8, {
      width: CONTENT_W,
      align: "center",
      lineBreak: false,
      ...(strap.url ? { link: strap.url } : {}),
    });
    if (total > 1) {
      doc.text(`Page ${i + 1} of ${total}`, X0, PAGE_BOTTOM - 18, {
        width: CONTENT_W,
        align: "right",
        lineBreak: false,
      });
    }
  }
};

// ---------------------------------------------------------------------------
// Entry point
// ---------------------------------------------------------------------------

/**
 * Render a tax invoice.
 *
 * @param {object} order       Order document (plain or lean). Must carry `invoice.number`.
 * @param {object} settings    Merged GLOBAL settings doc.
 * @param {object} productMap  `{ [productId]: product }` for HSN/GST fallback on
 *                             orders placed before tax snapshots existed.
 * @returns {Promise<Buffer>}
 */
export const generateInvoicePdf = async (order, settings = {}, productMap = {}) => {
  const f = computeTax(order, productMap, settings);
  assertReconciles(f);

  // No seller GSTIN means this is not a tax invoice and must not claim to be.
  const hasGstin = Boolean(settings?.tax?.gstNumber);
  const meta = {
    title: hasGstin ? "TAX INVOICE" : "INVOICE",
    number: order.invoice?.number ?? "—",
    issuedAt: order.invoice?.issuedAt ?? new Date(),
  };

  const doc = new PDFDocument({
    size: "A4",
    // Bottom margin is deliberately 0. This is a fixed-layout document: every y
    // is computed here and every page break is explicit. With a non-zero bottom
    // margin pdfkit auto-paginates whenever a write lands near the page foot,
    // which silently spawned a blank page per page when stamping the strapline.
    margins: { top: MARGIN, left: MARGIN, right: MARGIN, bottom: 0 },
    bufferPages: true, // page count is unknown until the last row is placed
    info: {
      Title: `${meta.title} ${meta.number}`,
      Author: settings?.general?.legalName ?? "Carnet MMM",
    },
  });

  doc.registerFont(P, FONT_REGULAR);
  doc.registerFont(PB, FONT_SEMIBOLD);

  const chunks = [];
  doc.on("data", (c) => chunks.push(c));
  const done = new Promise((resolve, reject) => {
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
  });

  let y = drawHeader(doc, order, settings, meta);
  y = drawParties(doc, order, y);
  y = drawItemsHeader(doc, y);

  const itemsBottom = PAGE_BOTTOM - 24; // leave room for the strapline
  for (const line of f.lines) {
    const rowH = itemRowHeight(doc, line);
    if (y + rowH > itemsBottom) {
      doc.addPage();
      y = drawItemsHeader(doc, MARGIN);
    }
    drawItemRow(doc, line, y, rowH);
    y += rowH;
  }

  // Summary and footer live on the last page only. If they will not fit under
  // the final row, start a fresh page for them.
  const SUMMARY_H = 150;
  const FOOTER_H = 96;
  if (y + 14 + SUMMARY_H + FOOTER_H > PAGE_BOTTOM - 24) {
    doc.addPage();
    y = MARGIN;
  } else {
    y += 14;
  }

  y = drawSummary(doc, order, f, settings, y);
  if (order.invoiceNotes) y = drawNotes(doc, order.invoiceNotes, y, FOOTER_H);
  drawFooter(doc, settings, y);

  stampPageFurniture(doc, settings);
  doc.end();
  return done;
};

// ---------------------------------------------------------------------------
// Issuance — numbering, storage, persistence
// ---------------------------------------------------------------------------

/** Statuses with no invoice yet. `returned` keeps its invoice and is excluded. */
export const NO_INVOICE_STATUSES = ["pending_payment", "placed", "cancelled"];

/**
 * Payment states that can carry an invoice. `refunded` is a paid order that was
 * later returned — it keeps the invoice it was issued; reversing it is a credit
 * note, not a withdrawal.
 */
export const INVOICE_PAYMENT_STATUSES = ["paid", "refunded"];

/**
 * Why an order cannot have an invoice yet, or `null` when it can.
 *
 * Two gates, both required: the order is confirmed, and it is paid. Order status
 * alone is not enough — an admin can move an unpaid online order forward, and a
 * COD order is confirmed long before the cash is collected. An issued invoice is
 * immutable and prints the payment state, so issuing it early freezes
 * "Status: Pending · Balance Due" onto the legal document and hands an unpaid
 * customer something that reads like a receipt. Online orders become paid when
 * Razorpay confirms; COD orders when the collected cash is reconciled
 * (admin/cod).
 *
 * @returns {null | "CANCELLED" | "NOT_CONFIRMED" | "PAYMENT_PENDING"}
 */
export const invoiceBlockReason = (order) => {
  if (order?.status === "cancelled") return "CANCELLED";
  if (NO_INVOICE_STATUSES.includes(order?.status)) return "NOT_CONFIRMED";
  if (!INVOICE_PAYMENT_STATUSES.includes(order?.payment?.status)) return "PAYMENT_PENDING";
  return null;
};

export const isInvoiceAvailable = (order) => invoiceBlockReason(order) === null;

/** Customer-facing sentence for a block reason. */
export const invoiceBlockMessage = (reason, order) => {
  switch (reason) {
    case "CANCELLED":
      return "Cancelled orders have no invoice";
    case "NOT_CONFIRMED":
      return "The invoice is issued once the order is confirmed";
    case "PAYMENT_PENDING":
      return order?.payment?.method === "cod"
        ? "The invoice is issued once the cash-on-delivery payment is collected"
        : "The invoice is issued once the online payment is received";
    default:
      return null;
  }
};

/** R2 object key. The `invoices/` prefix is private — never public-read. */
export const invoiceKeyFor = (fyYear, orderId) => `invoices/${fyYear}/${orderId}.pdf`;

/** Filename for a download: invoice numbers contain slashes, paths cannot. */
export const invoiceFilename = (number) => `${String(number).replace(/\//g, "-")}.pdf`;

/** Load and merge the GLOBAL settings doc over the defaults. */
export const loadInvoiceSettings = async () => {
  const doc = await Settings.findById("GLOBAL").lean();
  const out = {};
  for (const section of Object.keys(DEFAULT_SETTINGS)) {
    out[section] = { ...DEFAULT_SETTINGS[section], ...(doc?.[section] ?? {}) };
  }
  // Settings → Tax → "GST enabled" off: the seller is not issuing GST
  // invoices, so drop the GSTIN. Every renderer keys "TAX INVOICE" and the
  // GSTIN row off its presence.
  if (out.tax?.gstEnabled === false) out.tax = { ...out.tax, gstNumber: "" };
  return out;
};
const loadSettings = loadInvoiceSettings;

/**
 * Products referenced by an order, for HSN/GST fallback.
 *
 * `mongoose.trusted` is required: `sanitizeFilter` is enabled globally and would
 * otherwise strip the `$in` operator, silently matching nothing.
 */
const loadProductMap = async (order) => {
  const ids = [...new Set((order.items ?? []).map((i) => i.productId).filter(Boolean))];
  if (!ids.length) return {};
  const products = await Product.find({ _id: mongoose.trusted({ $in: ids }) }).lean();
  return Object.fromEntries(products.map((p) => [p._id, p]));
};

/**
 * Ensure an order has an issued invoice, generating one if it does not.
 *
 * Idempotent: an order whose `invoice.generated` is already true is returned
 * untouched. The PDF is NEVER regenerated. Under GST an invoice is immutable
 * once issued — its number has been reported and the customer may already hold
 * a copy, so re-rendering it (with, say, a corrected address) would produce two
 * different documents sharing one number.
 *
 * CREDIT NOTE: amending an order after its invoice is issued requires issuing a
 * credit note against the original invoice number, not editing this document.
 * That flow would begin here — load the issued invoice, allocate a credit-note
 * number from its own counter sequence, and render the delta. Out of scope.
 *
 * @param {import('mongoose').Document} order  A live Order document (not lean).
 * @returns {Promise<{ number: string, key: string, warnings: string[], buffer?: Buffer }>}
 */
export const ensureInvoice = async (order) => {
  // Every caller checks first; this is the backstop so no path can issue (or
  // serve) an invoice for an unconfirmed or unpaid order.
  const blocked = invoiceBlockReason(order);
  if (blocked) {
    const err = new Error(invoiceBlockMessage(blocked, order));
    err.code = "INVOICE_NOT_AVAILABLE";
    err.reason = blocked;
    throw err;
  }

  const settings = await loadSettings();
  const warnings = [];
  if (!settings?.tax?.gstNumber) warnings.push("SELLER_GSTIN_MISSING");

  if (order.invoice?.generated && order.invoice?.key) {
    return { number: order.invoice.number, key: order.invoice.key, warnings };
  }

  // Reuse a number already stamped on this order. A previous attempt may have
  // allocated one and then failed at storage; allocating again would issue a
  // second number for the same sale.
  let { number, fyYear, issuedAt } = order.invoice ?? {};
  if (!number) {
    fyYear = fyYearFor(new Date());
    number = await nextInvoiceNumber(fyYear);
    issuedAt = new Date();
  }
  fyYear = fyYear ?? fyYearFor(issuedAt ?? new Date());
  issuedAt = issuedAt ?? new Date();

  // Stamp the number onto the document before rendering — the PDF prints it.
  order.set("invoice.number", number);
  order.set("invoice.fyYear", fyYear);
  order.set("invoice.issuedAt", issuedAt);

  const productMap = await loadProductMap(order);
  const buffer = await generateInvoicePdf(order.toObject ? order.toObject() : order, settings, productMap);

  // Object storage is where the issued copy lives, but it must not decide
  // whether a customer can get their invoice. If the upload fails the number is
  // still persisted (so it is never reissued), `key` stays null, and the next
  // request re-renders from the same order snapshot and retries the upload.
  const key = invoiceKeyFor(fyYear, order._id);
  let storedKey = null;
  try {
    await uploadPrivateBuffer({ key, body: buffer, contentType: "application/pdf" });
    storedKey = key;
  } catch (err) {
    warnings.push("INVOICE_STORAGE_UNAVAILABLE");
    logger.error({ err, orderId: order._id, invoiceNumber: number }, "invoice upload failed; serving the PDF directly");
  }

  order.set("invoice.key", storedKey);
  order.set("invoice.generated", true);
  await order.save();

  logger.info({ orderId: order._id, invoiceNumber: number, key: storedKey }, "invoice generated");
  return { number, key: storedKey, warnings, buffer };
};

/**
 * The issued invoice's PDF bytes, generating it first if needed.
 * Used by downloads and the invoice email.
 */
export const getInvoicePdf = async (order) => {
  const out = await ensureInvoice(order);
  const bytes = out.buffer ?? (await getPrivateObjectBuffer(out.key));
  return { ...out, bytes, filename: invoiceFilename(out.number) };
};

let logoDataUri;
const logoAsDataUri = () => {
  if (logoDataUri === undefined) {
    try {
      logoDataUri = `data:image/png;base64,${fs.readFileSync(LOGO).toString("base64")}`;
    } catch {
      logoDataUri = null;
    }
  }
  return logoDataUri;
};

/**
 * HTML version of the invoice (see invoice.template.js). The order must already
 * carry its invoice number — call ensureInvoice first.
 *
 * @param {object} order
 * @param {object} [opts]
 * @param {boolean} [opts.email]   Email body: no inline logo, no print bar.
 * @param {string}  [opts.intro]   HTML-safe greeting shown above the invoice.
 */
export const buildInvoiceHtml = async (order, { email = false, intro } = {}) => {
  const settings = await loadSettings();
  const productMap = await loadProductMap(order);
  const plain = order.toObject ? order.toObject() : order;
  const f = computeTax(plain, productMap, settings);
  const meta = {
    title: settings?.tax?.gstNumber ? "TAX INVOICE" : "INVOICE",
    number: plain.invoice?.number ?? "—",
    issuedAt: plain.invoice?.issuedAt ?? new Date(),
  };
  return renderInvoiceHtml({
    order: plain,
    settings,
    f,
    meta,
    fmt: { formatINR, formatDate, amountInWords },
    colours: COLOURS,
    logoDataUri: email ? null : logoAsDataUri(),
    intro,
    printable: !email,
  });
};

const escapeHtml = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

/**
 * Email the invoice: HTML invoice in the body, PDF attached.
 *
 * @param {import('mongoose').Document} order
 * @param {object} [opts]
 * @param {string} [opts.to]       Recipient; defaults to the customer's account email.
 * @param {string} [opts.message]  Optional note from the admin, shown above the invoice.
 * @returns {Promise<{ to: string, number: string }>}
 */
export const emailInvoice = async (order, { to, message } = {}) => {
  let recipient = to?.trim();
  let customerName = order.address?.name ?? "";
  if (!recipient) {
    const user = await User.findById(order.userId).select("email name").lean();
    recipient = user?.email;
    customerName = customerName || user?.name || "";
  }
  if (!recipient) {
    const err = new Error("This customer has no email address on file. Enter one to send the invoice.");
    err.code = "NO_RECIPIENT";
    throw err;
  }

  const { number, bytes, filename } = await getInvoicePdf(order);
  const settings = await loadSettings();
  const store = settings?.general?.storeName ?? "Carnet MMM";

  const greeting = customerName ? `Hi ${escapeHtml(customerName.split(" ")[0])},` : "Hello,";
  const note = message?.trim()
    ? `<p style="margin:0 0 10px">${escapeHtml(message.trim()).replace(/\n/g, "<br>")}</p>`
    : "";
  const intro =
    `<p style="margin:0 0 10px">${greeting}</p>` +
    note +
    `<p style="margin:0">Please find the invoice <b>${escapeHtml(number)}</b> for your order ` +
    `<b>#${escapeHtml(order.orderNumber)}</b> below. A PDF copy is attached for your records.</p>`;

  const html = await buildInvoiceHtml(order, { email: true, intro });
  const text =
    `${greeting.replace(/<[^>]+>/g, "")}\n\n` +
    (message?.trim() ? `${message.trim()}\n\n` : "") +
    `Your invoice ${number} for order #${order.orderNumber} is attached as a PDF.\n\n— ${store}`;

  await sendMail({
    to: recipient,
    subject: `Invoice ${number} for your ${store} order #${order.orderNumber}`,
    html,
    text,
    attachments: [{ filename, content: bytes, contentType: "application/pdf" }],
    critical: true,
  });

  logger.info({ orderId: order._id, invoiceNumber: number, to: recipient }, "invoice emailed");
  return { to: recipient, number };
};

/** Fresh presigned GET. Short-lived — the URL is a bearer token for a PII document. */
export const signedInvoiceUrl = (key, { download = false, number } = {}) =>
  presignGet({
    key,
    expiresIn: 600,
    ...(download && number ? { downloadFilename: invoiceFilename(number) } : {}),
  });

export default { generateInvoicePdf, computeTax, formatINR, formatDate, amountInWords, fyYearFor };
