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

/**
 * Start an OTP verification flow. In dev (no Twilio creds), we short-circuit
 * with a fake session and the always-accepted code "123456".
 */
export const startVerification = async (phone) => {
  if (!isConfigured()) {
    logger.warn({ phone }, "Twilio not configured; using DEV OTP (123456)");
    return { sid: `dev_${Date.now()}`, channel: "sms", dev: true };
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
  if (!isConfigured()) {
    return { approved: code === "123456", dev: true };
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
