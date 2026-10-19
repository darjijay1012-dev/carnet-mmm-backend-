/**
 * Transactional email bodies.
 *
 * Every template returns `{ subject, text, html }`. The plain-text part is not
 * belt-and-braces: an HTML-only message scores badly with spam filters, and
 * some of these are login codes — a message that lands in spam is
 * indistinguishable from a broken login.
 *
 * All of them are built on the one shared layout in emailLayout.js, which
 * carries the logo, the brand colours, and the footer with the store address,
 * phone, support email, privacy and delete-account links.
 */
import {
  BRAND,
  STORE,
  button,
  codeBlock,
  deleteAccountUrl,
  esc,
  inr,
  layout,
  orderTable,
  privacyUrl,
  textBody,
} from "./emailLayout.js";

const FONT =
  "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";
const INK = "#1A1A1A";
const MUTED = "#6B6B6B";
const NAVY = "#1C2951";

/** Body paragraph in the shared type scale. */
const p = (html, { size = 14 } = {}) =>
  `<p style="margin:0 0 12px;font-family:${FONT};font-size:${size}px;line-height:1.65;color:${INK};">${html}</p>`;

const subtle = (html) =>
  `<p style="margin:0 0 12px;font-family:${FONT};font-size:13px;line-height:1.65;color:${MUTED};">${html}</p>`;

const OTP_NOTE = `You are receiving this because someone used this address on ${BRAND}. If that was not you, ignore this email — no account is created or changed without the code above.`;

const hi = (name) => (name ? `Hi ${esc(name)},` : "Hi,");

/* ── Sign-in and account ─────────────────────────────────────────────── */

export const otpLogin = ({ code, ttlMinutes }) => ({
  subject: `${code} is your ${BRAND} sign-in code`,
  text: textBody([
    `Your ${BRAND} sign-in code is ${code}.`,
    ``,
    `It expires in ${ttlMinutes} minutes and can only be used once.`,
    `If you didn't try to sign in, you can safely ignore this email.`,
  ]),
  html: layout(
    "Sign in to your account",
    `${codeBlock(code, ttlMinutes)}
     ${subtle(`Enter this code in the app to finish signing in. It expires in <strong style="color:${INK};">${esc(ttlMinutes)} minutes</strong> and works only once.`)}`,
    { preheader: `${code} — expires in ${ttlMinutes} minutes`, note: OTP_NOTE },
  ),
});

export const otpSignup = ({ code, ttlMinutes, name }) => ({
  subject: `${code} — verify your email for ${BRAND}`,
  text: textBody([
    hi(name).replace(/&amp;/g, "&"),
    ``,
    `Your ${BRAND} verification code is ${code}.`,
    ``,
    `Enter it in the app to finish creating your account. It expires in ${ttlMinutes} minutes.`,
  ]),
  html: layout(
    "Verify your email",
    `${p(hi(name))}
     ${codeBlock(code, ttlMinutes)}
     ${subtle("Enter this code in the app to finish creating your account.")}`,
    { preheader: `${code} — expires in ${ttlMinutes} minutes`, note: OTP_NOTE },
  ),
});

export const otpPasswordReset = ({ code, ttlMinutes }) => ({
  subject: `${code} is your ${BRAND} password reset code`,
  text: textBody([
    `Your ${BRAND} password reset code is ${code}.`,
    ``,
    `It expires in ${ttlMinutes} minutes.`,
    `If you didn't ask to reset your password, ignore this email — your password has not changed.`,
  ]),
  html: layout(
    "Reset your password",
    `${codeBlock(code, ttlMinutes)}
     ${subtle("Enter this code in the app to choose a new password.")}`,
    {
      preheader: `${code} — expires in ${ttlMinutes} minutes`,
      note: "If you didn't ask to reset your password, ignore this email — your password has not changed.",
    },
  ),
});

export const passwordChanged = ({ name }) => ({
  subject: `Your ${BRAND} password was changed`,
  text: textBody([
    hi(name),
    ``,
    `Your ${BRAND} password was just changed.`,
    ``,
    `If this wasn't you, reset it immediately from the app and contact us on ${STORE.phone}.`,
  ]),
  html: layout(
    "Your password was changed",
    `${p(hi(name))}
     ${p("Your password was just changed. You can keep using the app as normal.")}
     ${subtle(`If this wasn't you, reset it from the app straight away and call us on <a href="tel:${STORE.phone.replace(/\s/g, "")}" style="color:${NAVY};">${esc(STORE.phone)}</a>.`)}`,
    { preheader: "Your password was just changed." },
  ),
});

export const welcome = ({ name }) => ({
  subject: `Welcome to ${BRAND}`,
  text: textBody([
    hi(name),
    ``,
    `Welcome to ${BRAND} — stationery, art and office supplies from our shop on M.G. Road, Godhra, delivered to your door.`,
    ``,
    `Browse the catalogue in the app to get started.`,
  ]),
  html: layout(
    `Welcome to ${BRAND}`,
    `${p(hi(name))}
     ${p("Stationery, art and office supplies from our shop on M.G. Road, Godhra — now delivered to your door.")}
     ${subtle("Your cart and orders stay with your account, so you can pick up where you left off on any device.")}`,
    { preheader: "Stationery, art and office supplies, delivered." },
  ),
});

/* ── Orders ──────────────────────────────────────────────────────────── */

export const orderConfirmation = ({
  name,
  orderNumber,
  items = [],
  subtotal,
  delivery,
  discount,
  couponCode,
  gst,
  gstRate,
  total,
  paymentMethod,
  address,
}) => {
  const paidLine =
    paymentMethod === "cod"
      ? "Pay cash when your order arrives."
      : "Payment received — thank you.";

  const addressHtml = address
    ? subtle(
        `Delivering to<br><strong style="color:${INK};">${esc(address.name ?? "")}</strong><br>${esc(
          [address.line1, address.line2, address.city, address.pincode]
            .filter(Boolean)
            .join(", "),
        )}`,
      )
    : "";

  return {
    subject: `Order ${orderNumber} confirmed — ${BRAND}`,
    text: textBody([
      hi(name),
      ``,
      `Your order ${orderNumber} is confirmed.`,
      ``,
      ...items.map((i) => `  ${i.name} × ${i.qty ?? 1} — ${inr((i.price ?? 0) * (i.qty ?? 1))}`),
      ``,
      subtotal != null ? `Subtotal: ${inr(subtotal)}` : "",
      delivery != null ? `Delivery: ${delivery > 0 ? inr(delivery) : "Free"}` : "",
      discount ? `Discount${couponCode ? ` (${couponCode})` : ""}: -${inr(discount)}` : "",
      gst != null ? `GST${gstRate ? ` (${gstRate}%)` : ""} — included: ${inr(gst)}` : "",
      total != null ? `Total: ${inr(total)}` : "",
      ``,
      paidLine,
    ].filter((l) => l !== "")),
    html: layout(
      "Your order is confirmed",
      `${p(hi(name))}
       ${p(`Order <strong style="color:${NAVY};">${esc(orderNumber)}</strong> is confirmed. ${esc(paidLine)}`)}
       ${orderTable({ items, subtotal, delivery, discount, couponCode, gst, gstRate, total })}
       ${addressHtml}`,
      { preheader: `Order ${orderNumber} confirmed · ${total != null ? inr(total) : ""}` },
    ),
  };
};

/* ── Order status ────────────────────────────────────────────────────── */

/**
 * One builder for every post-confirmation status email. They differ only in
 * heading, lead sentence and what extra detail is worth showing, so keeping
 * them in one shape stops them drifting apart as copy is edited.
 */
const orderStatusMail = ({
  heading,
  lead,
  name,
  orderNumber,
  items = [],
  subtotal,
  delivery,
  discount,
  couponCode,
  gst,
  gstRate,
  total,
  extraHtml = "",
  extraText = [],
  preheader,
}) => ({
  subject: `${heading} — order ${orderNumber}`,
  text: textBody(
    [
      hi(name),
      ``,
      lead,
      ``,
      ...items.map((i) => `  ${i.name} × ${i.qty ?? 1}`),
      ``,
      total != null ? `Order total: ${inr(total)}` : "",
      ...extraText,
    ].filter((l) => l !== ""),
  ),
  html: layout(
    heading,
    `${p(hi(name))}
     ${p(lead)}
     ${orderTable({ items, subtotal, delivery, discount, couponCode, gst, gstRate, total })}
     ${extraHtml}`,
    { preheader: preheader ?? `${heading} · ${orderNumber}` },
  ),
});

export const orderShipped = (o) =>
  orderStatusMail({
    ...o,
    heading: "Your order has shipped",
    lead: `Order <strong style="color:${NAVY};">${esc(o.orderNumber)}</strong> has left our counter and is on its way to you.`,
    extraHtml: o.trackingUrl ? button("Track your order", o.trackingUrl) : "",
    extraText: o.trackingUrl ? [``, `Track it: ${o.trackingUrl}`] : [],
  });

export const orderOutForDelivery = (o) =>
  orderStatusMail({
    ...o,
    heading: "Out for delivery today",
    lead: `Order <strong style="color:${NAVY};">${esc(o.orderNumber)}</strong> is out for delivery and should reach you today.`,
    extraHtml: o.trackingUrl ? button("Track your order", o.trackingUrl) : "",
    extraText: o.trackingUrl ? [``, `Track it: ${o.trackingUrl}`] : [],
  });

export const orderDelivered = (o) =>
  orderStatusMail({
    ...o,
    heading: "Delivered",
    lead: `Order <strong style="color:${NAVY};">${esc(o.orderNumber)}</strong> has been delivered. We hope it is all as expected.`,
    extraHtml: subtle(
      `Something not right? Reply from Help &amp; Support in the app and we'll sort it out.`,
    ),
    extraText: [``, `Something not right? Write to us from Help & Support in the app.`],
  });

export const orderCancelled = (o) =>
  orderStatusMail({
    ...o,
    heading: "Your order was cancelled",
    lead: `Order <strong style="color:${NAVY};">${esc(o.orderNumber)}</strong> has been cancelled${o.reason ? ` — ${esc(o.reason)}` : ""}.`,
    extraHtml: subtle(
      o.refundExpected
        ? "Any amount you paid is being refunded to the original payment method. Banks usually take 5–7 working days to show it."
        : "Nothing has been charged for this order.",
    ),
    extraText: [
      ``,
      o.refundExpected
        ? "Any amount you paid is being refunded to the original payment method (5–7 working days)."
        : "Nothing has been charged for this order.",
    ],
  });

export const refundProcessed = ({ name, orderNumber, amount, method }) => ({
  subject: `Refund sent for order ${orderNumber}`,
  text: textBody([
    hi(name),
    ``,
    `We've sent a refund of ${inr(amount)} for order ${orderNumber}.`,
    ``,
    `It goes back to ${method ?? "the original payment method"}. Banks usually take 5–7 working days to show it.`,
  ]),
  html: layout(
    "Your refund is on its way",
    `${p(hi(name))}
     ${p(`We've sent a refund of <strong style="color:${NAVY};">${inr(amount)}</strong> for order <strong style="color:${NAVY};">${esc(orderNumber)}</strong>.`)}
     ${subtle(`It goes back to ${esc(method ?? "the original payment method")}. Banks usually take 5–7 working days to show it.`)}`,
    { preheader: `${inr(amount)} refunded for ${orderNumber}` },
  ),
});

/* ── Support ─────────────────────────────────────────────────────────── */

export const supportReply = ({ name, subject, message, ticketId }) => ({
  subject: `Re: ${subject} — ${BRAND} support`,
  text: textBody([
    hi(name),
    ``,
    `We've replied to your support request "${subject}".`,
    ``,
    message,
    ``,
    `You can reply from Help & Support in the app.`,
    ticketId ? `Reference: ${ticketId}` : "",
  ].filter((l) => l !== "")),
  html: layout(
    "We've replied to your request",
    `${p(hi(name))}
     ${subtle(`About: <strong style="color:${INK};">${esc(subject)}</strong>`)}
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:14px 0 6px;">
       <tr><td style="padding:16px 18px;background:#FBF8F3;border-left:3px solid ${NAVY};border-radius:6px;font-family:${FONT};font-size:14px;line-height:1.65;color:${INK};white-space:pre-wrap;">${esc(message)}</td></tr>
     </table>
     ${subtle("Reply from Help &amp; Support in the app and we'll pick it up from there.")}`,
    {
      preheader: String(message).slice(0, 120),
      note: ticketId ? `Reference: ${esc(ticketId)}` : "",
    },
  ),
});

/* ── Bulk inquiries (internal) ───────────────────────────────────────── */

export const bulkInquiryAlert = ({
  name,
  institution,
  quantity,
  requiredBy,
  phone,
  email,
  productsNeeded,
}) => ({
  subject: `Bulk inquiry — ${name}`,
  text: textBody([
    `New bulk inquiry.`,
    ``,
    `Name: ${name}`,
    `Institution: ${institution ?? "—"}`,
    `Quantity: ${quantity ?? "—"}`,
    `Needed by: ${requiredBy ?? "—"}`,
    `Phone: ${phone}`,
    `Email: ${email ?? "—"}`,
    ``,
    `Details:`,
    productsNeeded,
  ]),
  html: layout(
    "New bulk inquiry",
    `${p(`<strong style="color:${NAVY};">${esc(name)}</strong>${institution ? ` · ${esc(institution)}` : ""}`)}
     ${subtle(
       [
         `Quantity: ${esc(quantity ?? "—")}`,
         `Needed by: ${esc(requiredBy ?? "—")}`,
         `Phone: ${esc(phone)}`,
         `Email: ${esc(email ?? "—")}`,
       ].join("<br>"),
     )}
     <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:14px 0 0;">
       <tr><td style="padding:16px 18px;background:#FBF8F3;border-radius:6px;font-family:${FONT};font-size:14px;line-height:1.65;color:${INK};white-space:pre-wrap;">${esc(productsNeeded)}</td></tr>
     </table>`,
    { preheader: `Bulk inquiry from ${name}` },
  ),
});

/* ── Operations (internal) ───────────────────────────────────────────── */

export const dailySalesDigest = ({ date, orders, revenue, pending, topProducts = [] }) => ({
  subject: `${BRAND} — ${date}: ${orders} orders, ${inr(revenue)}`,
  text: textBody([
    `${BRAND} daily digest — ${date}`,
    ``,
    `Orders: ${orders}`,
    `Revenue: ${inr(revenue)}`,
    `Awaiting dispatch: ${pending}`,
    ``,
    ...(topProducts.length ? ["Top products:"] : []),
    ...topProducts.map((t) => `  ${t.name} — ${t.units} units`),
  ]),
  html: layout(
    `Daily digest — ${date}`,
    `${orderTable({
      items: topProducts.map((t) => ({ name: t.name, qty: t.units, price: 0 })),
    })}
     ${p(`Orders: <strong>${esc(orders)}</strong> · Revenue: <strong>${inr(revenue)}</strong> · Awaiting dispatch: <strong>${esc(pending)}</strong>`)}`,
    { preheader: `${orders} orders · ${inr(revenue)}` },
  ),
});

export const lowStockAlert = ({ products = [] }) => ({
  subject: `${BRAND} — ${products.length} product${products.length === 1 ? "" : "s"} low on stock`,
  text: textBody([
    `These products are at or below their low-stock threshold:`,
    ``,
    ...products.map((p2) => `  ${p2.name} — ${p2.stock} left`),
  ]),
  html: layout(
    "Low stock",
    `${p("These products are at or below their low-stock threshold:")}
     ${orderTable({ items: products.map((p2) => ({ name: p2.name, qty: p2.stock, price: 0 })) })}`,
    { preheader: `${products.length} product(s) low on stock` },
  ),
});

/* ── Admin accounts ──────────────────────────────────────────────────── */

export const adminInvite = ({ name, invitedBy, role, link, hours }) => ({
  subject: `You've been invited to the ${BRAND} admin panel`,
  text: textBody([
    hi(name),
    ``,
    `${invitedBy} has invited you to the ${BRAND} admin panel as ${role}.`,
    ``,
    `Set your password: ${link}`,
    `This link expires in ${hours} hours.`,
  ]),
  html: layout(
    "You've been invited",
    `${p(hi(name))}
     ${p(`<strong style="color:${NAVY};">${esc(invitedBy)}</strong> has invited you to the ${BRAND} admin panel as <strong style="color:${NAVY};">${esc(role)}</strong>.`)}
     ${button("Set your password", link)}
     ${subtle(`This link expires in ${esc(hours)} hours.`)}`,
    { preheader: `Admin access as ${role}` },
  ),
});

export const adminPasswordReset = ({ name, link, minutes }) => ({
  subject: `Reset your ${BRAND} admin password`,
  text: textBody([
    hi(name),
    ``,
    `Reset your admin password: ${link}`,
    `This link expires in ${minutes} minutes.`,
    ``,
    `If you didn't ask for this, ignore this email.`,
  ]),
  html: layout(
    "Reset your admin password",
    `${p(hi(name))}
     ${button("Choose a new password", link)}
     ${subtle(`This link expires in ${esc(minutes)} minutes.`)}`,
    {
      preheader: "Reset your admin password",
      note: "If you didn't ask for this, ignore this email — nothing has changed.",
    },
  ),
});

export { privacyUrl, deleteAccountUrl };
