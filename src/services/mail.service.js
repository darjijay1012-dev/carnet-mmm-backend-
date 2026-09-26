import nodemailer from "nodemailer";
import env from "../config/env.js";
import logger from "../config/logger.js";
import ApiError from "../utils/ApiError.js";

let transporter = null;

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

export const isMailConfigured = () => Boolean(env.SMTP_HOST);

/**
 * Send one message.
 *
 * `critical` decides what a failure means. A receipt or a digest is best-effort
 * — losing one must never fail the request that triggered it, so the default is
 * to log and move on. A login code is the opposite: if it was not sent, the
 * caller has to know, otherwise the user sits on an OTP screen waiting for mail
 * that will never arrive and has no way to tell that from a slow inbox.
 */
export const sendMail = async ({ to, subject, text, html, critical = false }) => {
  const t = getTransporter();
  if (!t) {
    if (critical) {
      logger.error({ to, subject }, "Critical mail not sent — SMTP is not configured.");
      throw new ApiError(502, "MAIL_SEND_FAILED", "We couldn't send the email. Please try again shortly.");
    }
    logger.info({ to, subject }, "Mail not sent — SMTP not configured");
    return { sent: false };
  }

  try {
    const info = await t.sendMail({
      from: env.MAIL_FROM ?? env.SMTP_USER ?? "no-reply@carnet.app",
      to,
      subject,
      text,
      html,
    });
    return { sent: true, messageId: info.messageId };
  } catch (err) {
    logger.warn({ err, to, subject }, "Mail send failed");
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
  const t = getTransporter();
  if (!t) return { ok: false, error: "SMTP_HOST is not configured" };
  try {
    await t.verify();
    return { ok: true, message: `SMTP reachable as ${env.SMTP_USER ?? "anonymous"}` };
  } catch (err) {
    return { ok: false, error: err?.message ?? "SMTP verification failed" };
  }
};
