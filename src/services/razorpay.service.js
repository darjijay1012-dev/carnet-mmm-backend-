import Razorpay from "razorpay";
import { createHmac, timingSafeEqual } from "node:crypto";
import env from "../config/env.js";
import logger from "../config/logger.js";
import ApiError from "../utils/ApiError.js";

/**
 * Two key pairs can be configured:
 *
 *  - "primary" — RAZORPAY_KEY_ID / _SECRET / _WEBHOOK_SECRET. Every real order.
 *  - "test"    — RAZORPAY_TEST_KEY_ID / _SECRET / _WEBHOOK_SECRET. Only orders
 *                placed in admin Test Mode with "Razorpay Test" selected, so
 *                the whole flow can be exercised with no real money while the
 *                store keeps taking live payments.
 *
 * An order remembers which pair created it (`payment.gatewayMode`), and every
 * later call for it — verify, capture, refund, refund status — uses that pair.
 * A payment can only be refunded through the account that took it.
 */
const clients = new Map();

const credsFor = (gateway = "primary") =>
  gateway === "test"
    ? {
        keyId: env.RAZORPAY_TEST_KEY_ID,
        secret: env.RAZORPAY_TEST_KEY_SECRET,
        webhookSecret: env.RAZORPAY_TEST_WEBHOOK_SECRET,
      }
    : { keyId: env.RAZORPAY_KEY_ID, secret: env.RAZORPAY_KEY_SECRET, webhookSecret: env.RAZORPAY_WEBHOOK_SECRET };

const getClient = (gateway = "primary") => {
  if (clients.has(gateway)) return clients.get(gateway);
  const { keyId, secret } = credsFor(gateway);
  if (!keyId || !secret) return null;
  const client = new Razorpay({ key_id: keyId, key_secret: secret });
  clients.set(gateway, client);
  return client;
};

/** Which key pair an order's payment belongs to. */
export const gatewayFor = (order) => (order?.payment?.gatewayMode === "test" ? "test" : "primary");

/** The public key id the app opens checkout with, for a key pair. */
export const keyIdFor = (gateway = "primary") => credsFor(gateway).keyId ?? null;

export const isConfigured = () => Boolean(getClient());
export const isTestGatewayConfigured = () => Boolean(env.RAZORPAY_TEST_KEY_ID && env.RAZORPAY_TEST_KEY_SECRET);

const modeOf = (id = "") => {
  if (id.startsWith("rzp_live_")) return "live";
  if (id.startsWith("rzp_test_")) return "test";
  return id ? "unknown" : null;
};

/** `test` / `live` from the key prefix, or null when unconfigured. */
export const keyMode = (gateway = "primary") => modeOf(keyIdFor(gateway) ?? "");

/** Authenticated no-op call proving the key id + secret pair is valid. */
export const testConnection = async (gateway = "primary") => {
  const rzp = getClient(gateway);
  if (!rzp) {
    return {
      ok: false,
      error:
        gateway === "test"
          ? "RAZORPAY_TEST_KEY_ID / RAZORPAY_TEST_KEY_SECRET are not set on the server"
          : "RAZORPAY_KEY_ID / RAZORPAY_KEY_SECRET are not set on the server",
    };
  }
  try {
    await rzp.orders.all({ count: 1 });
    return { ok: true, message: `Razorpay credentials valid (${keyMode(gateway)} mode)` };
  } catch (err) {
    const detail = err?.error?.description ?? err?.message ?? "request failed";
    return { ok: false, error: `Razorpay rejected the credentials: ${detail}` };
  }
};

export const createOrder = async ({ amountInPaise, currency = "INR", receipt, notes = {}, gateway = "primary" }) => {
  const rzp = getClient(gateway);
  if (!rzp) {
    // Never fake a test-gateway order: test mode refuses to start without keys.
    if (gateway === "test") throw ApiError.badGateway("PAYMENT_CREATE_FAILED", "Razorpay test keys are not configured");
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
    logger.error({ err, gateway }, "Razorpay createOrder failed");
    throw ApiError.badGateway("PAYMENT_CREATE_FAILED", "Could not create payment order");
  }
};

const hmacEquals = (secret, payload, signature) => {
  const expected = createHmac("sha256", secret).update(payload).digest("hex");
  const a = Buffer.from(expected, "hex");
  const b = Buffer.from(signature ?? "", "hex");
  return a.length === b.length && timingSafeEqual(a, b);
};

export const verifySignature = ({ orderId, paymentId, signature, gateway = "primary" }) => {
  const { secret } = credsFor(gateway);
  if (!secret) {
    // dev convenience — accept any non-empty signature. Never for the test
    // pair: an order only uses it when its keys are configured.
    return gateway === "primary" && Boolean(signature && signature.length > 0);
  }
  return hmacEquals(secret, `${orderId}|${paymentId}`, signature);
};

/** True when the body was signed with either configured webhook secret. */
export const verifyWebhookSignature = (rawBody, signature) =>
  ["primary", "test"].some((gateway) => {
    const { webhookSecret } = credsFor(gateway);
    return Boolean(webhookSecret) && hmacEquals(webhookSecret, rawBody, signature);
  });

/**
 * The instrument the customer actually paid with ("card" | "upi" | "netbanking"
 * | "wallet" | "emi" | "paylater"), read back from the gateway after capture.
 *
 * Razorpay only knows this once the payment exists, so it cannot be set when
 * the order is created. Returns null rather than throwing: a label is never
 * worth failing a captured payment over.
 */
export const fetchPaymentMethod = async (paymentId, gateway = "primary") => {
  const rzp = getClient(gateway);
  if (!rzp || !paymentId) return null;
  try {
    const payment = await rzp.payments.fetch(paymentId);
    return payment?.method ?? null;
  } catch (err) {
    logger.warn({ err, paymentId }, "Could not read the payment method from Razorpay");
    return null;
  }
};

/**
 * Make sure a payment the customer completed is actually captured, and report
 * what it was paid with. Returns `{ status, method }`, or null when it could
 * not be read.
 *
 * With "automatic capture" on in the Razorpay dashboard (the default) this is
 * a read. On an account set to manual capture a payment stops at `authorized`:
 * the money is only held, refunds against it fail, and Razorpay reverses it on
 * its own after a few days. Capturing here closes that gap. Never throws — the
 * order is paid either way and must not be held up by this.
 */
export const ensureCaptured = async (paymentId, gateway = "primary") => {
  const rzp = getClient(gateway);
  if (!rzp || !paymentId) return null;
  try {
    let payment = await rzp.payments.fetch(paymentId);
    if (payment?.status === "authorized") {
      payment = await rzp.payments.capture(paymentId, payment.amount, payment.currency);
      logger.info({ paymentId, gateway }, "Captured an authorized Razorpay payment");
    }
    return { status: payment?.status ?? null, method: payment?.method ?? null };
  } catch (err) {
    logger.warn({ err, paymentId }, "Could not read or capture the Razorpay payment");
    return null;
  }
};

/**
 * The payment that settled a Razorpay order, if the customer paid at all:
 * a captured one first, else one that is still only authorized. Null when
 * nothing was paid (or Razorpay is not configured).
 *
 * Throws on a gateway error, so a caller can tell "not paid" from "could not
 * check" — the second must never be treated as the first when the next step
 * is cancelling the order.
 */
export const findPaidPayment = async (razorpayOrderId, gateway = "primary") => {
  const rzp = getClient(gateway);
  if (!rzp || !razorpayOrderId || razorpayOrderId.startsWith("order_dev_")) return null;
  const res = await rzp.orders.fetchPayments(razorpayOrderId);
  const items = res?.items ?? [];
  return items.find((p) => p.status === "captured") ?? items.find((p) => p.status === "authorized") ?? null;
};

/**
 * True when Razorpay answered that the order does not exist for these keys —
 * an order created in test mode looked up with live keys, for example. That is
 * a definite "not paid here", unlike a timeout or a 5xx.
 */
export const isUnknownToGateway = (err) => err?.statusCode === 400 || err?.statusCode === 404;

/** Tests only: swap in a fake Razorpay client for a key pair. */
export const __setClientForTests = (fake, gateway = "primary") => {
  clients.set(gateway, fake);
};

export const createRefund = async ({ paymentId, amountInPaise, notes, gateway = "primary" }) => {
  const rzp = getClient(gateway);
  if (!rzp) {
    if (gateway === "test") throw ApiError.badGateway("REFUND_FAILED", "Razorpay test keys are not configured");
    return { id: `rfnd_dev_${Date.now()}`, status: "processed" };
  }
  try {
    return await rzp.payments.refund(paymentId, { amount: amountInPaise, notes });
  } catch (err) {
    logger.error({ err, paymentId, gateway }, "Razorpay refund failed");
    const detail = err?.error?.description;
    throw ApiError.badGateway("REFUND_FAILED", detail ? `Razorpay: ${detail}` : "Could not initiate refund");
  }
};

/**
 * Current state of a refund on Razorpay (`pending` | `processed` | `failed`).
 * The fallback for when the refund webhook is not configured or was missed.
 */
export const fetchRefund = async ({ paymentId, refundId, gateway = "primary" }) => {
  const rzp = getClient(gateway);
  if (!rzp) return { id: refundId, status: gateway === "test" ? "pending" : "processed" };
  return rzp.payments.fetchRefund(paymentId, refundId);
};
