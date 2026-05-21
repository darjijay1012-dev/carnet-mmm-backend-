import Razorpay from "razorpay";
import { createHmac, timingSafeEqual } from "node:crypto";
import env from "../config/env.js";
import logger from "../config/logger.js";
import ApiError from "../utils/ApiError.js";

let client = null;

const getClient = () => {
  if (client) return client;
  if (!env.RAZORPAY_KEY_ID || !env.RAZORPAY_KEY_SECRET) return null;
  client = new Razorpay({
    key_id: env.RAZORPAY_KEY_ID,
    key_secret: env.RAZORPAY_KEY_SECRET,
  });
  return client;
};

export const isConfigured = () => Boolean(getClient());

export const createOrder = async ({ amountInPaise, currency = "INR", receipt, notes = {} }) => {
  const rzp = getClient();
  if (!rzp) {
    logger.warn("Razorpay not configured; returning stub order");
    return {
      id: `order_dev_${Date.now()}`,
      amount: amountInPaise,
      currency,
      receipt,
      notes,
      status: "created",
    };
  }
  try {
    return await rzp.orders.create({ amount: amountInPaise, currency, receipt, notes });
  } catch (err) {
    logger.error({ err }, "Razorpay createOrder failed");
    throw ApiError.badGateway("PAYMENT_CREATE_FAILED", "Could not create payment order");
  }
};

export const verifySignature = ({ orderId, paymentId, signature }) => {
  if (!env.RAZORPAY_KEY_SECRET) {
    // dev convenience — accept any non-empty signature
    return Boolean(signature && signature.length > 0);
  }
  const expected = createHmac("sha256", env.RAZORPAY_KEY_SECRET)
    .update(`${orderId}|${paymentId}`)
    .digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signature, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
};

export const verifyWebhookSignature = (rawBody, signature) => {
  if (!env.RAZORPAY_WEBHOOK_SECRET) return false;
  const expected = createHmac("sha256", env.RAZORPAY_WEBHOOK_SECRET)
    .update(rawBody)
    .digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signature, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
};

export const createRefund = async ({ paymentId, amountInPaise, notes }) => {
  const rzp = getClient();
  if (!rzp) return { id: `rfnd_dev_${Date.now()}`, status: "processed" };
  try {
    return await rzp.payments.refund(paymentId, { amount: amountInPaise, notes });
  } catch (err) {
    logger.error({ err, paymentId }, "Razorpay refund failed");
    throw ApiError.badGateway("REFUND_FAILED", "Could not initiate refund");
  }
};
