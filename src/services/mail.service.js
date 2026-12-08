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


const HTTP_TIMEOUT_MS = 10_000;

/**
 * Every configured transport, best first. HTTP providers lead (see the note
 * above); SMTP comes last as the fallback. Sending walks this list, so with
 * both a Brevo key and Gmail SMTP configured, a Brevo outage or a blocked SMTP
 * port alone can never stop a login code from going out.
 */
const configuredProviders = () => [
  ...(env.BREVO_API_KEY ? ["brevo"] : []),
  ...(env.RESEND_API_KEY ? ["resend"] : []),
  ...(env.SMTP_HOST ? ["smtp"] : []),
];

/** Which transport is tried first. */
const activeProvider = () => configuredProviders()[0] ?? null;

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

const transporters = new Map(); // port → pooled transport

/**
 * The configured SMTP port, plus the other submission port as a fallback:
 * 465 (implicit TLS) ↔ 587 (STARTTLS). Some hosts block one and not the
 * other, and a blocked port fails as a silent connect timeout.
 */
const smtpPorts = () => {
  const primary = env.SMTP_PORT ?? 587;
  const alt = primary === 465 ? 587 : primary === 587 ? 465 : null;
  return alt ? [primary, alt] : [primary];
};

/** Errors that mean "could not reach the server", not "server said no". */
const isConnectError = (err) =>
  ["ETIMEDOUT", "ECONNECTION", "ECONNREFUSED", "ECONNRESET", "ESOCKET", "EHOSTUNREACH", "ENETUNREACH"].includes(
    err?.code,
  ) || err?.command === "CONN";

const getTransporter = (port = env.SMTP_PORT ?? 587) => {
  if (transporters.has(port)) return transporters.get(port);
  if (!env.SMTP_HOST) return null;
  const transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port,
    // Explicit for the configured port; by convention for the fallback port.
    secure: port === (env.SMTP_PORT ?? 587) ? (env.SMTP_SECURE ?? port === 465) : port === 465,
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
    connectionTimeout: 7000,
    greetingTimeout: 5000,
    socketTimeout: 10000,
  });
  transporters.set(port, transporter);
  return transporter;
};

/** SMTP send, trying the fallback port only when the first cannot connect. */
const sendViaSmtp = async (message) => {
  let lastErr;
  for (const port of smtpPorts()) {
    try {
      const info = await getTransporter(port).sendMail(message);
      if (port !== (env.SMTP_PORT ?? 587)) {
        logger.warn({ port }, "SMTP sent on the fallback port — the configured SMTP_PORT is blocked on this host");
      }
      return { sent: true, messageId: info.messageId };
    } catch (err) {
      lastErr = err;
      if (!isConnectError(err)) throw err; // auth / recipient errors: another port won't help
      logger.warn({ err, port }, "SMTP port unreachable");
    }
  }
  throw lastErr;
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

  const message = {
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
  };

  let lastErr;
  for (const p of configuredProviders()) {
    try {
      const out =
        p === "smtp" ? await sendViaSmtp(message) : await sendViaHttp(p, { to, subject, text, html, attachments });
      logger.debug({ provider: p, to, messageId: out.messageId }, "Mail sent.");
      return out;
    } catch (err) {
      lastErr = err;
      // `provider` is logged because the same symptom means different things
      // per transport: on smtp an ETIMEDOUT is almost always a blocked outbound
      // port, while on an HTTP provider it is more likely an unverified sender.
      logger.warn({ err, provider: p, to, subject }, "Mail send failed");
    }
  }

  if (critical) {
    logger.error(
      { providers: configuredProviders(), to, subject, code: lastErr?.code },
      "Critical mail not sent by any transport. If SMTP timed out, this host blocks outbound SMTP: set BREVO_API_KEY.",
    );
    throw new ApiError(502, "MAIL_SEND_FAILED", "We couldn't send the email. Please try again shortly.", {
      cause: lastErr,
    });
  }
  return { sent: false };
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

  let lastErr;
  for (const port of smtpPorts()) {
    try {
      await getTransporter(port).verify();
      return { ok: true, message: `SMTP reachable on port ${port} as ${env.SMTP_USER ?? "anonymous"}` };
    } catch (err) {
      lastErr = err;
      if (!isConnectError(err)) break;
    }
  }
  return {
    ok: false,
    error: isConnectError(lastErr)
      ? `SMTP ports ${smtpPorts().join("/")} are unreachable from this server (outbound SMTP blocked). Use BREVO_API_KEY instead.`
      : (lastErr?.message ?? "SMTP verification failed"),
  };
};

/**
 * Boot-time check, logged only: a host that blocks SMTP otherwise shows up as
 * "nobody can log in" with nothing in the logs until the first OTP request.
 */
export const checkMailTransportAtBoot = async () => {
  if (!activeProvider()) return;
  const r = await verifyMailTransport().catch((err) => ({ ok: false, error: err?.message }));
  if (r.ok) logger.info({ providers: configuredProviders() }, `Mail transport OK: ${r.message}`);
  else logger.error({ providers: configuredProviders() }, `MAIL TRANSPORT NOT WORKING — login codes cannot be sent: ${r.error}`);
};
