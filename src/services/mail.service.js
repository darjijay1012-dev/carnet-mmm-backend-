import nodemailer from "nodemailer";
import env from "../config/env.js";
import logger from "../config/logger.js";

let transporter = null;

const getTransporter = () => {
  if (transporter) return transporter;
  if (!env.SMTP_HOST) return null;
  transporter = nodemailer.createTransport({
    host: env.SMTP_HOST,
    port: env.SMTP_PORT ?? 587,
    secure: env.SMTP_PORT === 465,
    auth: env.SMTP_USER
      ? { user: env.SMTP_USER, pass: env.SMTP_PASS }
      : undefined,
  });
  return transporter;
};

export const sendMail = async ({ to, subject, text, html }) => {
  const t = getTransporter();
  if (!t) {
    logger.info({ to, subject }, "Mail not sent — SMTP not configured");
    return;
  }
  try {
    await t.sendMail({
      from: env.MAIL_FROM ?? "no-reply@husenih.com",
      to,
      subject,
      text,
      html,
    });
  } catch (err) {
    logger.warn({ err, to, subject }, "Mail send failed");
  }
};
