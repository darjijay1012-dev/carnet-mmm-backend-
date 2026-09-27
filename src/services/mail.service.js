import nodemailer from "nodemailer";
import env from "../config/env.js";
import logger from "../config/logger.js";
import ApiError from "../utils/ApiError.js";

/**
 * Outbound email, over whichever transport this host can actually use.
 *
 * Two kinds of transport, in priority order:
 *
 *   1. An HTTP provider (Brevo / Resend) — an ordinary HTTPS POST on port 443.
 *   2. SMTP via nodemailer — a socket on 465/587.
 *
 * The distinction is not cosmetic. Most PaaS hosts, Render included, block
 * outbound SMTP ports to stop their platforms being used for spam, and they do
 * it by *dropping* packets rather than refusing them. The failure therefore
 * looks like a hung request, not a network policy: the connection simply never
 * completes, and nodemailer reports ETIMEDOUT on CONN after the connection
 * timeout elapses. Nothing about the credentials or the port is wrong, and no
 * amount of retrying or switching between 465 and 587 helps — both are blocked.
 *
 * HTTPS cannot be blocked that way; it is the same port every other outbound
 * API call already uses.
 *
 * SMTP stays supported because it works fine in local development and needs no
 * third-party account, which keeps `npm run dev` self-contained.
 */

let transporter = null;

const HTTP_TIMEOUT_MS = 10_000;

/** Which transport to use. HTTP wins when configured — see the note above. */
const activeProvider = () => {
  if (env.BREVO_API_KEY) return "brevo";
  if (env.RESEND_API_KEY) return "resend";
  if (env.SMTP_HOST) return "smtp";
  return null;
};

const defaultFrom = () => env.MAIL_FROM ?? env.SMTP_USER ?? "no-reply@carnet.app";

/**
 * Split `"Carnet MMM <a@b.com>"` into its parts. The HTTP APIs want the name
 * and address as separate fields, where SMTP accepts the combined form.
 */
const parseFrom = (value) => {
  const m = /^\s*(.*?)\s*<([^>]+)>\s*$/.exec(value ?? "");
  if (m) return { name: m[1].replace(/^"|"$/g, "") || undefined, email: m[2].trim() };
  return { name: undefined, email: (value ?? "").trim() };
};

const recipients = (to) =>
  (Array.isArray(to) ? to : String(to).split(",")).map((x) => String(x).trim()).filter(Boolean);

/**
 * POST a message to an HTTP email provider.
 *
 * Always bounded by AbortSignal.timeout: fetch has no default timeout at all,
 * so without it a stalled provider would reintroduce exactly the open-ended
 * hang that moving off SMTP was meant to eliminate.
 */
const sendViaHttp = async (provider, { to, subject, text, html, attachments = [] }) => {
  const from = parseFrom(defaultFrom());
  const list = recipients(to);
  // Both APIs take attachments as base64 strings inside the JSON body.
  const encoded = attachments.map((a) => ({
    filename: a.filename,
    content: Buffer.isBuffer(a.content) ? a.content.toString("base64") : Buffer.from(a.content).toString("base64"),
  }));

  const [url, headers, body] =
    provider === "brevo"
      ? [
          "https://api.brevo.com/v3/smtp/email",
          { "api-key": env.BREVO_API_KEY, "content-type": "application/json", accept: "application/json" },
          {
            sender: { email: from.email, ...(from.name ? { name: from.name } : {}) },
            to: list.map((email) => ({ email })),
            subject,
            ...(html ? { htmlContent: html } : {}),
            ...(text ? { textContent: text } : {}),
            ...(encoded.length ? { attachment: encoded.map((a) => ({ name: a.filename, content: a.content })) } : {}),
          },
        ]
      : [
          "https://api.resend.com/emails",
          { authorization: `Bearer ${env.RESEND_API_KEY}`, "content-type": "application/json" },
          {
            from: from.name ? `${from.name} <${from.email}>` : from.email,
            to: list,
            subject,
            ...(html ? { html } : {}),
            ...(text ? { text } : {}),
            ...(encoded.length ? { attachments: encoded } : {}),
          },
        ];

  const res = await fetch(url, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(HTTP_TIMEOUT_MS),
  });

  const payload = await res.json().catch(() => ({}));
  if (!res.ok) {
    // Surface the provider's own message — "sender not verified" and "invalid
    // api key" are the two usual causes and are worth reading verbatim.
    const detail = payload?.message ?? payload?.error?.message ?? `HTTP ${res.status}`;
    throw new Error(`${provider} rejected the message: ${detail}`);
  }
  return { sent: true, messageId: payload?.messageId ?? payload?.id ?? null };
};

const getTransporter = () => {
  if (transporter) return transporter;
  if (!env.SMTP_HOST) return null;
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT ?? 587,
    // Explicit when set; fall back to the port convention only as a guess.
    secure: env.SMTP_SECURE ?? env.SMTP_PORT === 465,
    auth: env.SMTP_USER ? { user: env.SMTP_USER, pass: env.SMTP_PASS } : undefined,

    // Reuse connections. The OTP path sends one mail per signup/login attempt,
    // and without a pool each one pays a fresh TCP + TLS handshake + AUTH to
    // the provider before the first byte of the message moves.
    pool: true,
    maxConnections: 3,

    // Nodemailer's defaults here are connectionTimeout 2 min, greetingTimeout
    // 30 s and socketTimeout 10 min. The OTP send is awaited inline (see
    // emailOtp.service.js), so those defaults let one unreachable SMTP host
    // hold an HTTP request open for minutes — far past the app's 20 s client
    // timeout, which is why a blocked outbound SMTP port surfaced in the app
    // as "The request timed out" with no server-side error at all.
    // These values are deliberately shorter than that client timeout so a
    // failure comes back as a real, reportable error instead of a hang.
    connectionTimeout: 8000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  });
  return transporter;
};

export const isMailConfigured = () => activeProvider() !== null;

/**
 * Send one message.
 *
 * `critical` decides what a failure means. A receipt or a digest is best-effort
 * — losing one must never fail the request that triggered it, so the default is
 * to log and move on. A login code is the opposite: if it was not sent, the
 * caller has to know, otherwise the user sits on an OTP screen waiting for mail
 * that will never arrive and has no way to tell that from a slow inbox.
 *
 * `attachments` is `[{ filename, content: Buffer, contentType? }]`.
 */
export const sendMail = async ({ to, subject, text, html, attachments = [], critical = false }) => {
  const provider = activeProvider();
  if (!provider) {
    if (critical) {
      logger.error({ to, subject }, "Critical mail not sent — no email transport is configured.");
      throw new ApiError(502, "MAIL_SEND_FAILED", "We couldn't send the email. Please try again shortly.");
    }
    logger.info({ to, subject }, "Mail not sent — no email transport configured");
    return { sent: false };
  }

  try {
    if (provider !== "smtp") {
      const out = await sendViaHttp(provider, { to, subject, text, html, attachments });
      logger.debug({ provider, to, messageId: out.messageId }, "Mail sent.");
      return out;
    }

    const info = await getTransporter().sendMail({
      from: defaultFrom(),
      to,
      subject,
      text,
      html,
      attachments: attachments.map((a) => ({
        filename: a.filename,
        content: a.content,
        ...(a.contentType ? { contentType: a.contentType } : {}),
      })),
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    // `provider` is logged because the same symptom means different things per
    // transport: on smtp an ETIMEDOUT is almost always a blocked outbound port,
    // while on an HTTP provider it is far more likely an unverified sender.
    logger.warn({ err, provider, to, subject }, "Mail send failed");
    if (critical) {
      throw new ApiError(502, "MAIL_SEND_FAILED", "We couldn't send the email. Please try again shortly.", {
        cause: err,
      });
    }
    return { sent: false };
  }
};

/** Verify the SMTP credentials without sending anything (admin "test" button). */
export const verifyMailTransport = async () => {
  const provider = activeProvider();
  if (!provider) return { ok: false, error: "No email transport configured" };

  if (provider !== "smtp") {
    // No provider-agnostic "ping", so check the credential against a cheap
    // authenticated GET. A 401 means the key is wrong; anything 2xx means the
    // key works and, crucially, that HTTPS egress is open.
    const [url, headers] =
      provider === "brevo"
        ? ["https://api.brevo.com/v3/account", { "api-key": env.BREVO_API_KEY, accept: "application/json" }]
        : ["https://api.resend.com/domains", { authorization: `Bearer ${env.RESEND_API_KEY}` }];
    try {
      const res = await fetch(url, { headers, signal: AbortSignal.timeout(HTTP_TIMEOUT_MS) });
      if (!res.ok) return { ok: false, error: `${provider} API key rejected (HTTP ${res.status})` };
      return { ok: true, message: `${provider} API reachable, key accepted` };
    } catch (err) {
      return { ok: false, error: err?.message ?? `${provider} verification failed` };
    }
  }

  try {
    await getTransporter().verify();
    return { ok: true, message: `SMTP reachable as ${env.SMTP_USER ?? "anonymous"}` };
  } catch (err) {
    return { ok: false, error: err?.message ?? "SMTP verification failed" };
  }
};
