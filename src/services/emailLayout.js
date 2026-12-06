import env from "../config/env.js";

/**
 * The one layout every transactional email is built on.
 *
 * Constraints this is written against, all of them things mail clients do:
 *   - Outlook renders with Word, so layout is tables with explicit widths, not
 *     flexbox, grid or float.
 *   - <style> blocks and classes are stripped by Gmail's clipped view and by
 *     several webmail clients, so every rule is inline.
 *   - data: URIs and inline SVG are blocked, so the logo is a real PNG at an
 *     absolute https URL with width/height and alt text, and the wordmark is
 *     also written as text so a blocked image still reads as Carnet MMM.
 *   - Images are off by default for many recipients: nothing meaningful may
 *     live only inside one.
 *
 * Responsive without media queries: a max-width table that collapses naturally
 * on a 320–375px viewport.
 */

export const BRAND = "Carnet MMM";

const C = {
  navy: "#1C2951",
  navyLight: "#2D4070",
  amber: "#E8A020",
  ink: "#1A1A1A",
  muted: "#6B6B6B",
  line: "#E7E3DC",
  page: "#F5F3EF",
  surface: "#FFFFFF",
  soft: "#FBF8F3",
};

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

export const STORE = {
  name: BRAND,
  address: "Pinjarwad, M.G. Road, Godhra – 389001, Gujarat",
  phone: "+91 96013 13952",
  email: "husenistationery87@gmail.com",
};

const siteUrl = () => env.PUBLIC_SITE_URL ?? "https://carnet-mmm-marketing.vercel.app";
export const privacyUrl = () => `${siteUrl()}/privacy`;
export const deleteAccountUrl = () => `${siteUrl()}/delete-account`;

/** Escapes text that came from a customer, an admin or the catalogue. */
export const esc = (v) =>
  String(v ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");

export const inr = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;

/** A call-to-action that survives Outlook (padded table cell, not a styled <a>). */
export const button = (label, href) => `
<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0 8px;">
  <tr>
    <td align="center" bgcolor="${C.amber}" style="border-radius:8px;">
      <a href="${esc(href)}" style="display:inline-block;padding:13px 28px;font-family:${FONT};font-size:15px;font-weight:600;color:${C.ink};text-decoration:none;border-radius:8px;">${esc(label)}</a>
    </td>
  </tr>
</table>`;

/** The big monospaced code used by the OTP emails. */
export const codeBlock = (code, ttlMinutes) => `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:0 0 18px;">
  <tr>
    <td align="center" bgcolor="${C.soft}" style="padding:22px 12px;border:1px solid ${C.amber};border-radius:10px;">
      <div style="font-family:'SF Mono',Menlo,Consolas,'Courier New',monospace;font-size:34px;line-height:1.1;font-weight:700;letter-spacing:10px;color:${C.navy};">${esc(code)}</div>
      ${
        ttlMinutes
          ? `<div style="margin-top:10px;font-family:${FONT};font-size:12px;color:${C.muted};">Expires in ${esc(ttlMinutes)} minutes · single use</div>`
          : ""
      }
    </td>
  </tr>
</table>`;

/**
 * Order summary table. `items` are `{name, qty, price}` or order lines
 * (`{name, qty, unitPrice, lineTotal}`); the money rows are
 * only rendered when they apply, so a free-delivery order has no ₹0 line.
 */
export const orderTable = ({
  items = [],
  subtotal,
  delivery,
  discount,
  couponCode,
  gst,
  gstRate,
  total,
}) => {
  const row = (label, value, opts = {}) => `
  <tr>
    <td style="padding:7px 0;font-family:${FONT};font-size:13px;color:${opts.strong ? C.ink : C.muted};${opts.strong ? "font-weight:700;" : ""}">${label}</td>
    <td align="right" style="padding:7px 0;font-family:${FONT};font-size:${opts.strong ? "16px" : "13px"};color:${opts.strong ? C.navy : C.ink};${opts.strong ? "font-weight:700;" : ""}">${value}</td>
  </tr>`;

  const itemRows = items
    .map(
      (i) => `
  <tr>
    <td style="padding:10px 0;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:13px;color:${C.ink};">
      ${esc(i.name)}
      <span style="color:${C.muted};"> × ${esc(i.qty ?? 1)}</span>
    </td>
    <td align="right" style="padding:10px 0;border-bottom:1px solid ${C.line};font-family:${FONT};font-size:13px;color:${C.ink};white-space:nowrap;">${inr(i.lineTotal ?? (i.price ?? i.unitPrice ?? 0) * (i.qty ?? 1))}</td>
  </tr>`,
    )
    .join("");

  return `
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:18px 0 4px;border-collapse:collapse;">
  ${itemRows}
  <tr><td colspan="2" style="height:10px;"></td></tr>
  ${subtotal != null ? row("Subtotal", inr(subtotal)) : ""}
  ${delivery != null ? row("Delivery", delivery > 0 ? inr(delivery) : "Free") : ""}
  ${discount ? row(couponCode ? `Discount (${esc(couponCode)})` : "Discount", `− ${inr(discount)}`) : ""}
  ${gst != null ? row(gstRate ? `GST (${esc(gstRate)}%) — included` : "GST — included", inr(gst)) : ""}
  <tr><td colspan="2" style="padding-top:6px;border-top:1px solid ${C.line};"></td></tr>
  ${total != null ? row("Total", inr(total), { strong: true }) : ""}
</table>`;
};

/**
 * Wraps body HTML in the branded shell.
 *
 * @param {string} heading   H1 text, already plain.
 * @param {string} bodyHtml  Pre-escaped HTML for the card body.
 * @param {object} [opts]
 * @param {string} [opts.preheader] The grey line clients show beside the
 *   subject. Worth setting: otherwise they scrape the logo's alt text.
 * @param {string} [opts.note] Small print above the footer.
 */
export const layout = (heading, bodyHtml, { preheader = "", note = "" } = {}) => `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="color-scheme" content="light only">
<title>${esc(heading)}</title>
</head>
<body style="margin:0;padding:0;background:${C.page};">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:${C.page};">
  <tr>
    <td align="center" style="padding:24px 12px;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;width:100%;">

        <tr>
          <td align="center" bgcolor="${C.navy}" style="padding:22px 24px;border-radius:12px 12px 0 0;">
            <table role="presentation" cellpadding="0" cellspacing="0" border="0">
              <tr>
                <td style="padding-right:10px;" valign="middle">
                  <img src="${esc(env.EMAIL_LOGO_URL)}" width="36" height="36" alt="${esc(BRAND)}"
                       style="display:block;width:36px;height:36px;border:0;border-radius:8px;">
                </td>
                <td valign="middle" style="font-family:${FONT};font-size:18px;font-weight:700;color:#FFFFFF;letter-spacing:-0.2px;">
                  Carnet<span style="color:${C.amber};">MMM</span>
                </td>
              </tr>
            </table>
          </td>
        </tr>

        <tr>
          <td bgcolor="${C.surface}" style="padding:30px 28px;border-left:1px solid ${C.line};border-right:1px solid ${C.line};">
            <h1 style="margin:0 0 14px;font-family:${FONT};font-size:21px;line-height:1.3;font-weight:700;color:${C.navy};">${esc(heading)}</h1>
            ${bodyHtml}
            ${note ? `<p style="margin:22px 0 0;font-family:${FONT};font-size:12px;line-height:1.6;color:${C.muted};">${note}</p>` : ""}
          </td>
        </tr>

        <tr>
          <td bgcolor="${C.surface}" style="padding:20px 28px 26px;border:1px solid ${C.line};border-top:0;border-radius:0 0 12px 12px;">
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
              <tr><td style="border-top:1px solid ${C.line};padding-top:16px;">
                <p style="margin:0 0 4px;font-family:${FONT};font-size:13px;font-weight:700;color:${C.navy};">${esc(STORE.name)}</p>
                <p style="margin:0 0 2px;font-family:${FONT};font-size:12px;line-height:1.6;color:${C.muted};">${esc(STORE.address)}</p>
                <p style="margin:0 0 10px;font-family:${FONT};font-size:12px;line-height:1.6;color:${C.muted};">
                  <a href="tel:${esc(STORE.phone.replace(/\s/g, ""))}" style="color:${C.navyLight};text-decoration:none;">${esc(STORE.phone)}</a>
                  &nbsp;·&nbsp;
                  <a href="mailto:${esc(STORE.email)}" style="color:${C.navyLight};text-decoration:none;">${esc(STORE.email)}</a>
                </p>
                <p style="margin:0;font-family:${FONT};font-size:11px;line-height:1.7;color:${C.muted};">
                  <a href="${esc(privacyUrl())}" style="color:${C.navyLight};">Privacy</a>
                  &nbsp;·&nbsp;
                  <a href="${esc(deleteAccountUrl())}" style="color:${C.navyLight};">Delete your account</a>
                </p>
              </td></tr>
            </table>
          </td>
        </tr>

      </table>
    </td>
  </tr>
</table>
</body>
</html>`;

/** The plain-text footer, mirroring the HTML one. */
export const textFooter = () =>
  [
    "",
    "—",
    STORE.name,
    STORE.address,
    `${STORE.phone} · ${STORE.email}`,
    `Privacy: ${privacyUrl()}`,
    `Delete your account: ${deleteAccountUrl()}`,
  ].join("\n");

/** Plain-text body + the shared footer. */
export const textBody = (lines) => [...lines, textFooter()].join("\n");
