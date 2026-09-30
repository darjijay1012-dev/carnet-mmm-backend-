/**
 * Transactional email bodies.
 *
 * Every template returns BOTH `text` and `html`. That is not belt-and-braces:
 * an HTML-only message scores badly with spam filters, and these are login
 * codes — a message that lands in spam is indistinguishable from a broken
 * login. Keep the HTML to inline styles on a single card, with no external
 * stylesheet, no web font and no remote image, because mail clients strip all
 * three and the layout has to survive that.
 */

const BRAND = "Carnet MMM";
const ACCENT = "#E8A020";
const INK = "#1A1A1A";
const MUTED = "#6B6B6B";

const OTP_FOOTER = `You are receiving this because someone used this address on ${BRAND}. If that was not you, you can ignore this email — no account is created or changed without the code above.`;

const shell = (heading, bodyHtml, footer = OTP_FOOTER) => `
<div style="margin:0;padding:24px 12px;background:#F5F3EF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:480px;margin:0 auto;background:#FFFFFF;border-radius:12px;padding:32px 28px;border:1px solid #E7E3DC;">
    <p style="margin:0 0 24px;font-size:18px;font-weight:700;color:${INK};letter-spacing:-0.2px;">${BRAND}</p>
    <h1 style="margin:0 0 16px;font-size:20px;font-weight:600;color:${INK};line-height:1.35;">${heading}</h1>
    ${bodyHtml}
    <p style="margin:28px 0 0;padding-top:20px;border-top:1px solid #EFECE6;font-size:12px;color:${MUTED};line-height:1.6;">
      ${footer}
    </p>
  </div>
</div>`;

const codeBlock = (code) => `
  <div style="margin:0 0 20px;padding:18px;background:#FBF8F3;border:1px solid ${ACCENT};border-radius:10px;text-align:center;">
    <span style="font-family:'SF Mono',Menlo,Consolas,monospace;font-size:30px;font-weight:700;letter-spacing:9px;color:${INK};">${code}</span>
  </div>`;

export const otpLogin = ({ code, ttlMinutes }) => ({
  subject: `${code} is your ${BRAND} sign-in code`,
  text: [
    `Your ${BRAND} sign-in code is ${code}.`,
    ``,
    `It expires in ${ttlMinutes} minutes and can only be used once.`,
    `If you didn't try to sign in, you can safely ignore this email.`,
  ].join("\n"),
  html: shell(
    "Sign in to your account",
    `${codeBlock(code)}
     <p style="margin:0;font-size:14px;color:${MUTED};line-height:1.6;">
       Enter this code in the app to finish signing in. It expires in <strong style="color:${INK};">${ttlMinutes} minutes</strong> and works only once.
     </p>`,
  ),
});

export const otpSignup = ({ code, ttlMinutes, name }) => ({
  subject: `${code} — verify your email for ${BRAND}`,
  text: [
    `${name ? `Hi ${name},` : "Hi,"}`,
    ``,
    `Your ${BRAND} verification code is ${code}.`,
    ``,
    `Enter it in the app to finish creating your account. It expires in ${ttlMinutes} minutes.`,
    `If you didn't sign up, you can safely ignore this email.`,
  ].join("\n"),
  html: shell(
    name ? `Welcome, ${name}` : "Verify your email",
    `<p style="margin:0 0 20px;font-size:14px;color:${MUTED};line-height:1.6;">
       One step left — enter this code in the app to finish creating your account.
     </p>
     ${codeBlock(code)}
     <p style="margin:0;font-size:14px;color:${MUTED};line-height:1.6;">
       The code expires in <strong style="color:${INK};">${ttlMinutes} minutes</strong>.
     </p>`,
  ),
});

export const otpPasswordReset = ({ code, ttlMinutes }) => ({
  subject: `${code} is your ${BRAND} password reset code`,
  text: [
    `Your ${BRAND} password reset code is ${code}.`,
    ``,
    `Enter it in the app to choose a new password. It expires in ${ttlMinutes} minutes and can only be used once.`,
    `If you didn't ask to reset your password, ignore this email — your password stays the same.`,
  ].join("\n"),
  html: shell(
    "Reset your password",
    `${codeBlock(code)}
     <p style="margin:0;font-size:14px;color:${MUTED};line-height:1.6;">
       Enter this code in the app to choose a new password. It expires in <strong style="color:${INK};">${ttlMinutes} minutes</strong> and works only once.
     </p>`,
    `You are receiving this because a password reset was requested for this address on ${BRAND}. If that was not you, ignore this email — your password is not changed without the code above.`,
  ),
});

export const passwordChanged = ({ name }) => ({
  subject: `Your ${BRAND} password was changed`,
  text: [
    `${name ? `Hi ${name},` : "Hi,"}`,
    ``,
    `The password for your ${BRAND} account was just changed, and every other device was signed out.`,
    `If this wasn't you, reset your password from the app straight away and contact support.`,
  ].join("\n"),
  html: shell(
    "Your password was changed",
    `<p style="margin:0;font-size:14px;color:${MUTED};line-height:1.6;">
       ${name ? `Hi ${name}, the` : "The"} password for your account was just changed, and every other device was signed out.
       If this wasn't you, reset your password from the app straight away and contact support.
     </p>`,
    `This is a security notice about your ${BRAND} account.`,
  ),
});

export const welcome = ({ name }) => ({
  subject: `Welcome to ${BRAND}`,
  text: [
    `${name ? `Hi ${name},` : "Hi,"}`,
    ``,
    `Your ${BRAND} account is ready. You can now track orders, save addresses and keep a wishlist across devices.`,
    ``,
    `Happy shopping.`,
  ].join("\n"),
  html: shell(
    name ? `You're all set, ${name}` : "You're all set",
    `<p style="margin:0;font-size:14px;color:${MUTED};line-height:1.6;">
       Your account is ready. You can now track orders, save delivery addresses and keep a wishlist that follows you across devices.
     </p>`,
  ),
});

export const dailySalesDigest = ({ date, orders, revenue, pending, topProducts = [] }) => ({
  subject: `${BRAND} — ${date}: ${orders} orders, ₹${Number(revenue).toLocaleString("en-IN")}`,
  text: [
    `${BRAND} daily summary for ${date}`,
    ``,
    `Orders placed:    ${orders}`,
    `Revenue:          ₹${Number(revenue).toLocaleString("en-IN")}`,
    `Awaiting action:  ${pending}`,
    ``,
    topProducts.length ? `Top sellers:` : ``,
    ...topProducts.map((p, i) => `  ${i + 1}. ${p.name} — ${p.qty} sold`),
  ]
    .filter(Boolean)
    .join("\n"),
  html: shell(
    `Daily summary — ${date}`,
    `<table style="width:100%;border-collapse:collapse;font-size:14px;color:${INK};">
       <tr><td style="padding:6px 0;color:${MUTED};">Orders placed</td><td style="padding:6px 0;text-align:right;font-weight:600;">${orders}</td></tr>
       <tr><td style="padding:6px 0;color:${MUTED};">Revenue</td><td style="padding:6px 0;text-align:right;font-weight:600;">₹${Number(revenue).toLocaleString("en-IN")}</td></tr>
       <tr><td style="padding:6px 0;color:${MUTED};">Awaiting action</td><td style="padding:6px 0;text-align:right;font-weight:600;">${pending}</td></tr>
     </table>
     ${
       topProducts.length
         ? `<p style="margin:20px 0 8px;font-size:13px;font-weight:600;color:${INK};">Top sellers</p>
            <ol style="margin:0;padding-left:20px;font-size:13px;color:${MUTED};line-height:1.8;">
              ${topProducts.map((p) => `<li>${p.name} — ${p.qty} sold</li>`).join("")}
            </ol>`
         : ""
     }`,
  ),
});

const esc = (v) =>
  String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
const rupees = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN", { maximumFractionDigits: 2 })}`;

/** Sent when an order is placed (COD) or its online payment is captured. */
export const orderConfirmation = ({ name, orderNumber, items = [], subtotal, delivery, discount, couponCode, total, paymentMethod, address }) => {
  const payLabel = paymentMethod === "cod" ? `Cash on Delivery — please keep ${rupees(total)} ready` : "Paid online";
  const addressLine = [address?.line1, address?.line2, address?.city, address?.state, address?.pincode].filter(Boolean).join(", ");
  const row = (k, v, strong = false) =>
    `<tr><td style="padding:4px 0;color:${MUTED};">${k}</td><td style="padding:4px 0;text-align:right;${strong ? `font-weight:700;color:${INK};` : ""}">${v}</td></tr>`;
  return {
    subject: `Order #${orderNumber} confirmed — ${BRAND}`,
    text: [
      `${name ? `Hi ${name},` : "Hi,"}`,
      ``,
      `Thanks for your order #${orderNumber}. We'll notify you as it moves.`,
      ``,
      ...items.map((i) => `  ${i.qty} × ${i.name} — ${rupees(i.lineTotal)}`),
      ``,
      `Subtotal: ${rupees(subtotal)}`,
      `Delivery: ${delivery ? rupees(delivery) : "FREE"}`,
      discount ? `Discount${couponCode ? ` (${couponCode})` : ""}: -${rupees(discount)}` : ``,
      `Total: ${rupees(total)}`,
      `Payment: ${payLabel}`,
      addressLine ? `Delivering to: ${address?.name ?? ""}, ${addressLine}` : ``,
    ]
      .filter((l) => l !== ``)
      .join("\n"),
    html: shell(
      `Thanks${name ? `, ${esc(name)}` : ""}! Your order is confirmed`,
      `<p style="margin:0 0 16px;font-size:14px;color:${MUTED};line-height:1.6;">Order <strong style="color:${INK};">#${esc(orderNumber)}</strong>. We'll notify you in the app as it's packed, shipped and delivered.</p>
       <table style="width:100%;border-collapse:collapse;font-size:13px;color:${INK};margin-bottom:12px;">
         ${items
           .map(
             (i) =>
               `<tr><td style="padding:6px 0;border-bottom:1px solid #EFECE6;">${i.qty} × ${esc(i.name)}${i.variantLabel ? ` <span style="color:${MUTED};">(${esc(i.variantLabel)})</span>` : ""}</td><td style="padding:6px 0;border-bottom:1px solid #EFECE6;text-align:right;white-space:nowrap;">${rupees(i.lineTotal)}</td></tr>`,
           )
           .join("")}
       </table>
       <table style="width:100%;border-collapse:collapse;font-size:13px;color:${INK};">
         ${row("Subtotal", rupees(subtotal))}
         ${row("Delivery", delivery ? rupees(delivery) : "FREE")}
         ${discount ? row(`Discount${couponCode ? ` (${esc(couponCode)})` : ""}`, `-${rupees(discount)}`) : ""}
         ${row("Total", rupees(total), true)}
       </table>
       <p style="margin:16px 0 0;font-size:13px;color:${MUTED};line-height:1.6;"><strong style="color:${INK};">Payment:</strong> ${esc(payLabel)}${
         addressLine ? `<br><strong style="color:${INK};">Delivering to:</strong> ${esc(address?.name ?? "")}, ${esc(addressLine)}` : ""
       }</p>`,
      `You are receiving this because you placed an order on ${BRAND}. Questions? Reply to this email or use Help in the app.`,
    ),
  };
};

/** Admin alert listing products that just crossed their low-stock threshold. */
export const lowStockAlert = ({ products = [] }) => ({
  subject: `${BRAND} — ${products.length} product${products.length === 1 ? "" : "s"} low on stock`,
  text: [
    `These products are at or below their low-stock threshold:`,
    ``,
    ...products.map((p) => `  ${p.name} — ${p.stock <= 0 ? "OUT OF STOCK" : `${p.stock} left`}`),
  ].join("\n"),
  html: shell(
    "Low stock alert",
    `<table style="width:100%;border-collapse:collapse;font-size:13px;color:${INK};">
       ${products
         .map(
           (p) =>
             `<tr><td style="padding:6px 0;border-bottom:1px solid #EFECE6;">${esc(p.name)}</td><td style="padding:6px 0;border-bottom:1px solid #EFECE6;text-align:right;font-weight:600;color:${p.stock <= 0 ? "#E63946" : INK};">${p.stock <= 0 ? "Out of stock" : `${p.stock} left`}</td></tr>`,
         )
         .join("")}
     </table>`,
    `Sent because "Low stock alert email" is on in Settings → Notifications.`,
  ),
});

const button = (href, label) =>
  `<p style="margin:20px 0;"><a href="${href}" style="display:inline-block;background:${ACCENT};color:${INK};text-decoration:none;font-weight:700;font-size:14px;padding:12px 22px;border-radius:8px;">${label}</a></p>`;

/** A Super Admin added this person to the admin panel. */
export const adminInvite = ({ name, invitedBy, role, link, hours }) => ({
  subject: `You've been added to the ${BRAND} admin panel`,
  text: [
    `${name ? `Hi ${name},` : "Hi,"}`,
    ``,
    `${invitedBy ?? "An administrator"} added you to the ${BRAND} admin panel as ${role}.`,
    `Set your password to sign in: ${link}`,
    ``,
    `This link expires in ${hours} hours.`,
  ].join("\n"),
  html: shell(
    `You've been added to the admin panel`,
    `<p style="margin:0;font-size:14px;color:${MUTED};line-height:1.6;">
       ${esc(invitedBy ?? "An administrator")} added you to the ${BRAND} admin panel as <strong style="color:${INK};">${esc(role)}</strong>. Choose a password to sign in.
     </p>
     ${button(link, "Set my password")}
     <p style="margin:0;font-size:12px;color:${MUTED};line-height:1.6;">This link expires in ${hours} hours. If the button doesn't work, paste this into your browser:<br>${esc(link)}</p>`,
    `You are receiving this because an administrator of ${BRAND} added this address to the admin panel. If you weren't expecting it, ignore this email.`,
  ),
});

export const adminPasswordReset = ({ name, link, minutes }) => ({
  subject: `Reset your ${BRAND} admin password`,
  text: [
    `${name ? `Hi ${name},` : "Hi,"}`,
    ``,
    `Reset your admin password: ${link}`,
    ``,
    `This link expires in ${minutes} minutes. If you didn't ask for this, ignore this email — your password stays the same.`,
  ].join("\n"),
  html: shell(
    "Reset your admin password",
    `${button(link, "Choose a new password")}
     <p style="margin:0;font-size:12px;color:${MUTED};line-height:1.6;">This link expires in ${minutes} minutes and works once. If the button doesn't work, paste this into your browser:<br>${esc(link)}</p>`,
    `If you didn't ask to reset your password, you can ignore this email — nothing changes until the link is used.`,
  ),
});
