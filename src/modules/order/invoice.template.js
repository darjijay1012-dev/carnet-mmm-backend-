/**
 * HTML rendering of the tax invoice.
 *
 * Same document as the PDF drawn in invoice.service.js — same sections, same
 * wording, same palette — and it renders from the same `computeTax()` result,
 * so the two can never disagree on a figure. The PDF stays the legal copy that
 * is stored and downloaded; this HTML is what the customer reads in the invoice
 * email and what the admin panel shows as a print preview.
 *
 * Deliberately table-based with inline styles: Gmail and Outlook strip <style>
 * blocks and ignore flexbox/grid, and the same markup has to survive both an
 * inbox and a browser's print-to-PDF.
 */

const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");

import { invoiceDeliveryLabel, invoiceDiscountLabel, placeOfSupply } from "./invoice.labels.js";

const FONT = "'Poppins','Segoe UI',Roboto,Helvetica,Arial,sans-serif";

const addressLines = (addr = {}) => {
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

const TERMS = (phone, email) => [
  "Goods once sold are accepted for return only within 7 days of delivery, unused and in original packaging.",
  "Returns are subject to inspection and approval as per the Carnet MMM return policy.",
  "This is a computer-generated invoice and does not require a physical signature.",
  "All disputes are subject to Godhra, Panchmahal jurisdiction only.",
  `For support contact ${phone} or ${email}.`,
];

/**
 * @param {object} args
 * @param {object} args.order      Order (plain object).
 * @param {object} args.settings   Merged settings.
 * @param {object} args.f          `computeTax()` result.
 * @param {object} args.meta       `{ title, number, issuedAt }`.
 * @param {object} args.fmt        `{ formatINR, formatDate, amountInWords }`.
 * @param {object} args.colours    Invoice palette.
 * @param {string} [args.logoDataUri]  Inline logo for browser previews. Omitted
 *                                      in email, where data: images are blocked.
 * @param {string} [args.intro]    Optional message shown above the invoice (email).
 * @param {boolean} [args.printable]  Adds a print button + A4 print CSS.
 */
export const renderInvoiceHtml = ({ order, settings, f, meta, fmt, colours: C, logoDataUri, intro, printable }) => {
  const g = settings.general ?? {};
  const tax = settings.tax ?? {};
  const addr = order.address ?? {};
  const pay = order.payment ?? {};
  const { formatINR, formatDate, amountInWords } = fmt;

  const sellerLines =
    Array.isArray(g.addressLines) && g.addressLines.length ? g.addressLines : [g.storeAddress].filter(Boolean);
  const site = String(g.website ?? "").replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  const contactLine = tax.gstNumber
    ? `GSTIN: ${tax.gstNumber} &nbsp;|&nbsp; Phone: ${esc(g.storePhone)}`
    : `Phone: ${esc(g.storePhone)}`;

  // A bulk request supplies its own rows (Request No / Request Date).
  const metaRows = order.invoiceMetaRows
    ? [["Invoice No", meta.number], ["Invoice Date", formatDate(meta.issuedAt)], ...order.invoiceMetaRows]
    : [
        ["Invoice No", meta.number],
        ["Invoice Date", formatDate(meta.issuedAt)],
        ["Order ID", order.orderNumber ?? order._id],
        ["Order Date", formatDate(order.placedAt ?? order.createdAt)],
      ];
  if (order.awb) metaRows.push(["AWB No", order.awb]);

  const billLines = addressLines(addr);
  if (addr.businessName) billLines.unshift(addr.businessName);
  if (addr.gstin) billLines.push(`GSTIN: ${addr.gstin}`);
  const shipLines = addressLines(addr);
  if (addr.state) shipLines.push(`Place of Supply: ${placeOfSupply(order)}`);

  const rateLabel = (half) => {
    if (f.uniformRate == null) return "";
    return ` @ ${half ? f.uniformRate / 2 : f.uniformRate}%`;
  };
  const totals = [["Subtotal", formatINR(f.subtotalPaise)]];
  const discountLabel = invoiceDiscountLabel(order);
  if (discountLabel) totals.push([discountLabel, `- ${formatINR(f.discountPaise)}`]);
  totals.push(["Taxable Value", formatINR(f.taxableTotal)]);
  if (f.intra) {
    totals.push([`CGST${rateLabel(true)}`, formatINR(f.cgstTotal)]);
    totals.push([`SGST${rateLabel(true)}`, formatINR(f.sgstTotal)]);
  } else {
    totals.push([`IGST${rateLabel(false)}`, formatINR(f.igstTotal)]);
  }
  if (f.deliveryPaise || order.orderType === "bulk") totals.push([invoiceDeliveryLabel(order), formatINR(f.deliveryPaise)]);
  if (f.roundOffPaise) totals.push(["Round Off", formatINR(f.roundOffPaise)]);

  const tail = [["Amount Paid", formatINR(f.paidPaise)]];
  if (f.balancePaise > 0) tail.push(["Balance Due", formatINR(f.balancePaise)]);

  const payRows = order.invoicePaymentRows ?? [
    ["Method", pay.method === "cod" ? "Cash on Delivery" : "Online Payment"],
    ["Status", pay.status ? pay.status[0].toUpperCase() + pay.status.slice(1) : "—"],
    ["Transaction ID", pay.razorpayPaymentId ?? "—"],
    ["Paid On", pay.paidAt ? formatDate(pay.paidAt) : "—"],
  ];

  const th = (label, align = "left") =>
    `<th style="background:${C.navy};color:${C.white};font:600 10px ${FONT};letter-spacing:.3px;padding:8px 6px;text-align:${align};white-space:nowrap">${label}</th>`;
  const td = (v, align = "left", bold = false) =>
    `<td style="padding:9px 6px;border-bottom:1px solid ${C.divider};font:${bold ? 600 : 400} 11px ${FONT};color:${C.text};text-align:${align};vertical-align:top;white-space:nowrap">${v}</td>`;

  const itemRows = f.lines
    .map((l) => {
      const sub = [l.variantLabel, l.sku ? `SKU: ${l.sku}` : null].filter(Boolean).join(" · ");
      const desc =
        `<div style="font:600 11px ${FONT};color:${C.text};white-space:normal">${esc(l.name)}</div>` +
        (sub ? `<div style="font:400 9px ${FONT};color:${C.sub};margin-top:2px;white-space:normal">${esc(sub)}</div>` : "");
      return `<tr>
        ${td(l.sr, "center")}
        <td style="padding:9px 6px;border-bottom:1px solid ${C.divider};vertical-align:top;min-width:140px">${desc}</td>
        ${td(esc(l.hsn), "center")}
        ${td(l.qty, "center")}
        ${td(formatINR(l.ratePaise), "right")}
        ${td(l.discountPaise ? `-${formatINR(l.discountPaise)}` : "—", "right")}
        ${td(formatINR(l.taxablePaise), "right")}
        ${td(`${l.gstRate}%`, "center")}
        ${td(formatINR(l.amountPaise), "right", true)}
      </tr>`;
    })
    .join("");

  // Both boxes share one height so the grey panels line up.
  const partyMinH = 28 + Math.max(billLines.length, shipLines.length) * 17;
  const partyCol = (label, lines) => `
    <td width="50%" style="vertical-align:top;padding:0 5px">
      <div style="background:${C.navy};color:${C.white};font:600 10px ${FONT};letter-spacing:.5px;padding:6px 10px">${label}</div>
      <div style="background:${C.grey};padding:10px;min-height:${partyMinH}px">
        <div style="font:600 12px ${FONT};color:${C.text};margin-bottom:4px">${esc(addr.name ?? "—")}</div>
        ${lines.map((x) => `<div style="font:400 11px ${FONT};color:${C.sub};line-height:1.5">${esc(x)}</div>`).join("")}
      </div>
    </td>`;

  const kv = (rows, labelW = 110) =>
    rows
      .map(
        ([k, v]) =>
          `<tr><td style="font:400 11px ${FONT};color:${C.sub};padding:2px 0;width:${labelW}px">${esc(k)}:</td><td style="font:400 11px ${FONT};color:${C.text};padding:2px 0">${esc(v)}</td></tr>`,
      )
      .join("");

  const money = (rows) =>
    rows
      .map(
        ([k, v]) =>
          `<tr><td style="font:400 11px ${FONT};color:${C.sub};padding:3px 0">${esc(k)}</td><td style="font:400 11px ${FONT};color:${C.text};padding:3px 0;text-align:right;white-space:nowrap">${esc(v)}</td></tr>`,
      )
      .join("");

  const logo = logoDataUri
    ? `<img src="${logoDataUri}" width="56" height="56" alt="Carnet MMM" style="display:block;border:0">`
    : `<div style="width:56px;height:56px;background:${C.navy};color:${C.gold};font:700 20px ${FONT};line-height:56px;text-align:center">CM</div>`;

  const invoiceBody = `
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;margin:0 auto;background:${C.white};border-collapse:collapse">
    <tr><td style="padding:28px 28px 0">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
        <tr>
          <td style="vertical-align:top;width:66px">${logo}</td>
          <td style="vertical-align:top;padding-left:12px">
            <div style="font:600 18px ${FONT};color:${C.navy}">Carnet<span style="color:${C.gold};font-weight:400"> MMM</span></div>
            <div style="font:600 10px ${FONT};color:${C.gold};margin:2px 0 4px">${esc(g.legalName ?? g.storeName ?? "")}</div>
            ${sellerLines.map((x) => `<div style="font:400 10px ${FONT};color:${C.sub};line-height:1.5">${esc(x)}</div>`).join("")}
            <div style="font:400 10px ${FONT};color:${C.sub};line-height:1.5">${contactLine}</div>
            <div style="font:400 10px ${FONT};color:${C.sub};line-height:1.5">Email: ${esc(g.storeEmail)}</div>
          </td>
          <td style="vertical-align:top;text-align:right">
            <div style="font:600 20px ${FONT};color:${C.navy};margin-bottom:6px">${esc(meta.title)}</div>
            ${order.orderType === "bulk" ? `<div style="font:600 11px ${FONT};color:${C.navy};margin-bottom:5px">BULK ORDER</div>` : ""}
            <table role="presentation" cellpadding="0" cellspacing="0" style="margin-left:auto">
              ${metaRows
                .map(
                  ([k, v]) =>
                    `<tr><td style="font:400 11px ${FONT};color:${C.sub};text-align:right;padding:1px 8px 1px 0">${k}:</td><td style="font:600 11px ${FONT};color:${C.text};text-align:right;padding:1px 0;white-space:nowrap">${esc(v ?? "—")}</td></tr>`,
                )
                .join("")}
            </table>
          </td>
        </tr>
      </table>
      <div style="height:2px;background:${C.gold};margin:18px 0"></div>
    </td></tr>

    <tr><td style="padding:0 23px">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        ${partyCol("BILL TO", billLines)}
        ${partyCol("SHIP TO", shipLines)}
      </tr></table>
    </td></tr>

    <tr><td style="padding:18px 28px 0">
      <div style="overflow-x:auto">
      <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse">
        <thead><tr>
          ${th("#", "center")}${th("ITEM DESCRIPTION")}${th("HSN", "center")}${th("QTY", "center")}
          ${th("RATE", "right")}${th("DISC.", "right")}${th("TAXABLE", "right")}${th("GST%", "center")}${th("AMOUNT", "right")}
        </tr></thead>
        <tbody>${itemRows}</tbody>
      </table>
      </div>
    </td></tr>

    <tr><td style="padding:18px 28px 0">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:top;padding-right:18px">
          <div style="font:600 10px ${FONT};color:${C.navy};letter-spacing:.5px">AMOUNT IN WORDS</div>
          <div style="font:600 11px ${FONT};color:${C.text};margin:4px 0 14px">${esc(amountInWords(f.grandTotalPaise))}</div>
          <div style="font:600 10px ${FONT};color:${C.navy};letter-spacing:.5px;margin-bottom:4px">PAYMENT DETAILS</div>
          <table role="presentation" cellpadding="0" cellspacing="0">${kv(payRows)}</table>
        </td>
        <td style="vertical-align:top;width:280px">
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${money(totals)}</table>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:${C.cream};border:1px solid ${C.gold};margin:8px 0">
            <tr>
              <td style="font:600 12px ${FONT};color:${C.navy};padding:8px 10px">GRAND TOTAL</td>
              <td style="font:600 12px ${FONT};color:${C.navy};padding:8px 10px;text-align:right;white-space:nowrap">${formatINR(f.grandTotalPaise)}</td>
            </tr>
          </table>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0">${money(tail)}</table>
        </td>
      </tr></table>
    </td></tr>

    ${
      order.invoiceNotes
        ? `<tr><td style="padding:18px 28px 0">
      <div style="font:600 10px ${FONT};color:${C.navy};letter-spacing:.5px;margin-bottom:4px">NOTES</div>
      <div style="font:400 11px ${FONT};color:${C.sub};line-height:1.5;white-space:pre-line">${esc(order.invoiceNotes)}</div>
    </td></tr>`
        : ""
    }

    <tr><td style="padding:18px 28px 0">
      <div style="height:1px;background:${C.divider};margin-bottom:12px"></div>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr>
        <td style="vertical-align:top;padding-right:18px">
          <div style="font:600 10px ${FONT};color:${C.navy};letter-spacing:.5px;margin-bottom:4px">TERMS &amp; CONDITIONS</div>
          <ol style="margin:0;padding-left:16px">
            ${TERMS(g.storePhone ?? "—", g.storeEmail ?? "—")
              .map((t) => `<li style="font:400 9.5px ${FONT};color:${C.sub};line-height:1.5">${esc(t)}</li>`)
              .join("")}
          </ol>
        </td>
        <td style="vertical-align:top;width:280px">
          <div style="font:400 11px ${FONT};color:${C.sub}">For ${esc(g.legalName ?? g.storeName ?? "")}</div>
          <div style="height:34px"></div>
          ${g.authorisedSignatory ? `<div style="font:600 11px ${FONT};color:${C.text}">${esc(g.authorisedSignatory)}</div>` : ""}
          <div style="width:170px;border-top:1px solid ${C.navy};margin-top:4px"></div>
          <div style="font:400 10px ${FONT};color:${C.sub};margin-top:4px">Authorised Signatory</div>
        </td>
      </tr></table>
    </td></tr>

    <tr><td style="padding:22px 28px 28px;text-align:center;font:400 9.5px ${FONT};color:${C.muted}">
      Carnet MMM &nbsp;·&nbsp; Your Stationery, Delivered Smart.${
        site
          ? ` &nbsp;·&nbsp; <a href="${esc(g.website)}" style="color:${C.navy};text-decoration:none">${esc(site)}</a>`
          : ""
      }
    </td></tr>
  </table>`;

  const introBlock = intro
    ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:760px;margin:0 auto 16px">
        <tr><td style="font:400 14px ${FONT};color:${C.text};line-height:1.6;padding:0 4px">${intro}</td></tr>
      </table>`
    : "";

  const printCss = printable
    ? `<style>
        @page { size: A4; margin: 10mm; }
        @media print { .no-print { display: none !important; } body { background: #fff !important; padding: 0 !important; } }
      </style>`
    : "";
  const printBar = printable
    ? `<div class="no-print" style="max-width:760px;margin:0 auto 12px;text-align:right">
        <button onclick="window.print()" style="font:600 13px ${FONT};background:${C.navy};color:${C.white};border:0;border-radius:6px;padding:9px 16px;cursor:pointer">Print / Save as PDF</button>
      </div>`
    : "";

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(meta.title)} ${esc(meta.number)}</title>
${printCss}
</head>
<body style="margin:0;padding:24px 12px;background:${C.grey};-webkit-text-size-adjust:100%">
${printBar}
${introBlock}
${invoiceBody}
</body>
</html>`;
};

export default { renderInvoiceHtml };
