import twilio from "twilio";
import env from "../config/env.js";
import logger from "../config/logger.js";
import ApiError from "../utils/ApiError.js";

let client = null;

const getClient = () => {
  if (client) return client;
  if (!env.TWILIO_ACCOUNT_SID || !env.TWILIO_AUTH_TOKEN) return null;
  client = twilio(env.TWILIO_ACCOUNT_SID, env.TWILIO_AUTH_TOKEN);
  return client;
};

const isConfigured = () => Boolean(getClient() && env.TWILIO_VERIFY_SERVICE_SID);

// Dev/demo fallback: when Twilio is NOT configured and we're not in production,
// accept a fixed code so the auth → cart → checkout flow is testable without an
// SMS provider. Never active in production (isConfigured stays the gate there).
const DEV_OTP = "123456";
// Active when explicitly flagged (DEV_OTP_BYPASS=true) or when Twilio simply
// isn't configured — but never in production, regardless of the flag.
const devBypassEnabled = () =>
  env.NODE_ENV !== "production" && (env.DEV_OTP_BYPASS || !isConfigured());

/**
 * Start an OTP verification flow via Twilio Verify. When Twilio is unconfigured
 * outside production, returns a synthetic session and the dev code is accepted
 * by checkVerification. Throws only when unconfigured in production.
 */
export const startVerification = async (phone) => {
  if (devBypassEnabled()) {
    logger.warn({ phone }, `Twilio not configured — DEV OTP bypass active (code ${DEV_OTP})`);
    return { sid: "dev-session", channel: "sms", dev: true };
  }
  if (!isConfigured()) {
    logger.error({ phone }, "Twilio Verify not configured — cannot send OTP");
    throw ApiError.internal(
      "OTP_SERVICE_UNAVAILABLE",
      "OTP service is temporarily unavailable. Please try again later.",
    );
  }
  try {
    const v = await getClient()
      .verify.v2.services(env.TWILIO_VERIFY_SERVICE_SID)
      .verifications.create({ to: phone, channel: "sms" });
    return { sid: v.sid, channel: v.channel, dev: false };
  } catch (err) {
    logger.error({ err, phone }, "Twilio start failed");
    throw ApiError.badGateway("TWILIO_ERROR", "Could not send OTP, please try again");
  }
};

export const checkVerification = async (phone, code) => {
  if (devBypassEnabled()) {
    return { approved: code === DEV_OTP, dev: true };
  }
  if (!isConfigured()) {
    logger.error({ phone }, "Twilio Verify not configured — cannot verify OTP");
    throw ApiError.internal(
      "OTP_SERVICE_UNAVAILABLE",
      "OTP service is temporarily unavailable. Please try again later.",
    );
  }
  try {
    const result = await getClient()
      .verify.v2.services(env.TWILIO_VERIFY_SERVICE_SID)
      .verificationChecks.create({ to: phone, code });
    return { approved: result.status === "approved", dev: false };
  } catch (err) {
    // Twilio surfaces "not found" when a session expired
    if (err?.code === 20404) {
      throw ApiError.gone("OTP_EXPIRED", "Your OTP has expired, request a new one");
    }
    if (err?.code === 60200) {
      throw ApiError.badRequest("INVALID_OTP", "Invalid OTP code", { field: "otp" });
    }
    logger.error({ err, phone }, "Twilio check failed");
    throw ApiError.badGateway("TWILIO_ERROR", "Could not verify OTP, please try again");
  }
};
