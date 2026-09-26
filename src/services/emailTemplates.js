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

const shell = (heading, bodyHtml) => `
<div style="margin:0;padding:24px 12px;background:#F5F3EF;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;">
  <div style="max-width:480px;margin:0 auto;background:#FFFFFF;border-radius:12px;padding:32px 28px;border:1px solid #E7E3DC;">
    <p style="margin:0 0 24px;font-size:18px;font-weight:700;color:${INK};letter-spacing:-0.2px;">${BRAND}</p>
    <h1 style="margin:0 0 16px;font-size:20px;font-weight:600;color:${INK};line-height:1.35;">${heading}</h1>
    ${bodyHtml}
    <p style="margin:28px 0 0;padding-top:20px;border-top:1px solid #EFECE6;font-size:12px;color:${MUTED};line-height:1.6;">
      You are receiving this because someone used this address on ${BRAND}. If that was not you, you can ignore this email — no account is created or changed without the code above.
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
