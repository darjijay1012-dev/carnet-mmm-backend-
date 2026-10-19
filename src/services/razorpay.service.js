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

/** `test` / `live` from the key prefix, or null when unconfigured. */
export const keyMode = () => {
  const id = env.RAZORPAY_KEY_ID ?? "";
  if (id.startsWith("rzp_live_")) return "live";
  if (id.startsWith("rzp_test_")) return "test";
  return id ? "unknown" : null;
};

/** Authenticated no-op call proving the key id + secret pair is valid. */
export const testConnection = async () => {
  const rzp = getClient();
  if (!rzp) return { ok: false, error: "RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not set on the server" };
  try {
    await rzp.orders.all({ count: 1 });
    return { ok: true, message: `Razorpay credentials valid (${keyMode()} mode)` };
  } catch (err) {
    const detail = err?.error?.description ?? err?.message ?? "request failed";
    return { ok: false, error: `Razorpay rejected the credentials: ${detail}` };
  }
};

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

/**
 * The instrument the customer actually paid with ("card" | "upi" | "netbanking"
 * | "wallet" | "emi" | "paylater"), read back from the gateway after capture.
 *
 * Razorpay only knows this once the payment exists, so it cannot be set when
 * the order is created. Returns null rather than throwing: a label is never
 * worth failing a captured payment over.
 */
export const fetchPaymentMethod = async (paymentId) => {
  const rzp = getClient();
  if (!rzp || !paymentId) return null;
  try {
    const payment = await rzp.payments.fetch(paymentId);
    return payment?.method ?? null;
  } catch (err) {
    logger.warn({ err, paymentId }, "Could not read the payment method from Razorpay");
    return null;
  }
};

export const createRefund = async ({ paymentId, amountInPaise, notes }) => {
  const rzp = getClient();
  if (!rzp) return { id: `rfnd_dev_${Date.now()}`, status: "processed" };
  try {
    return await rzp.payments.refund(paymentId, { amount: amountInPaise, notes });
  } catch (err) {
    logger.error({ err, paymentId }, "Razorpay refund failed");
    const detail = err?.error?.description;
    throw ApiError.badGateway("REFUND_FAILED", detail ? `Razorpay: ${detail}` : "Could not initiate refund");
  }
};

/**
 * Current state of a refund on Razorpay (`pending` | `processed` | `failed`).
 * The fallback for when the refund webhook is not configured or was missed.
 */
export const fetchRefund = async ({ paymentId, refundId }) => {
  const rzp = getClient();
  if (!rzp) return { id: refundId, status: "processed" };
  return rzp.payments.fetchRefund(paymentId, refundId);
};
