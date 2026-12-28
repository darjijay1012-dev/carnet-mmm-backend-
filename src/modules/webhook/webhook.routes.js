import { Router } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import logger from "../../config/logger.js";
import env from "../../config/env.js";
import Order from "../order/order.model.js";
import Checkout from "../order/checkout.model.js";
import { Refund, Return } from "../order/order.model.js";
import { applyReturnCourierStatus, failRefund, settleRefund } from "../order/returnFlow.service.js";
import { verifyWebhookSignature } from "../../services/razorpay.service.js";
import { applyCourierStatus, setShipmentFields } from "../order/shipping.service.js";
import { markOrderPaid } from "../payment/payment.service.js";
import { bankReferenceFromRazorpay } from "../order/refundView.js";

const router = Router();

// Lightweight event-id store to make webhooks idempotent. Falls back to in-memory
// when Redis isn't enabled — fine for dev, replaced by Redis SETNX in prod.
const seenEvents = new Map();
const isSeen = (id) => {
  if (!id) return false;
  if (seenEvents.has(id)) return true;
  seenEvents.set(id, Date.now());
  if (seenEvents.size > 10_000) seenEvents.clear();
  return false;
};

router.post(
  "/razorpay",
  asyncHandler(async (req, res) => {
    const signature = req.header("x-razorpay-signature");
    if (!signature || !req.rawBody) {
      throw ApiError.unauthorized("MISSING_SIGNATURE", "Missing Razorpay signature");
    }
    const valid = verifyWebhookSignature(req.rawBody, signature);
    if (!valid) throw ApiError.unauthorized("INVALID_SIGNATURE", "Invalid Razorpay signature");

    const evt = req.body;
    if (isSeen(evt?.id)) return ok(res, { idempotent: true });

    try {
      switch (evt.event) {
        case "payment.captured": {
          const pmt = evt.payload?.payment?.entity;
          if (pmt?.order_id) {
            // Shared with the app's /payments/verify call; whichever lands
            // first marks the order paid and sends the confirmation, once.
            await markOrderPaid({
              razorpayOrderId: pmt.order_id,
              razorpayPaymentId: pmt.id,
              paidAt: pmt.created_at ? new Date(pmt.created_at * 1000) : new Date(),
            });
          }
          break;
        }
        case "payment.failed": {
          const pmt = evt.payload?.payment?.entity;
          if (pmt?.order_id) {
            // The customer can still try again on the same payment page, so
            // nothing is given up here.
            const r = await Checkout.updateOne(
              { razorpayOrderId: pmt.order_id, status: "open" },
              { $set: { paymentFailed: true } },
            );
            if (!r.matchedCount) {
              await Order.updateOne(
                { "payment.razorpayOrderId": pmt.order_id, "payment.status": "pending" },
                { $set: { "payment.status": "failed" } },
              );
            }
          }
          break;
        }
        // Settling finishes the return (Refund Processed + customer notified)
        // and flips the order's payment to refunded once the whole total is
        // back. The RRN/ARN is kept so the customer can quote it to their bank.
        case "refund.processed": {
          const refund = evt.payload?.refund?.entity;
          const doc = refund ? await Refund.findOne({ providerRefundId: refund.id }) : null;
          if (doc) await settleRefund(doc, { bankReference: bankReferenceFromRazorpay(refund) });
          break;
        }
        case "refund.failed": {
          const refund = evt.payload?.refund?.entity;
          const doc = refund ? await Refund.findOne({ providerRefundId: refund.id }) : null;
          if (doc) await failRefund(doc, refund.error_description ?? refund.error_reason ?? null);
          break;
        }
        default:
          logger.info({ event: evt.event }, "Unhandled Razorpay event");
      }
    } catch (err) {
      logger.error({ err, event: evt.event }, "Razorpay webhook handler failed");
    }

    return ok(res, { received: true });
  }),
);

router.post(
  "/shiprocket",
  asyncHandler(async (req, res) => {
    const provided = req.header("x-shiprocket-token") || req.header("x-webhook-secret");
    if (env.SHIPROCKET_WEBHOOK_SECRET) {
      const a = Buffer.from(env.SHIPROCKET_WEBHOOK_SECRET);
      const b = Buffer.from(provided ?? "");
      if (a.length !== b.length || !timingSafeEqual(a, b)) {
        throw ApiError.unauthorized("INVALID_SIGNATURE", "Invalid Shiprocket secret");
      }
    }
    const evt = req.body;
    const awb = evt?.awb || evt?.awb_code;
    if (!awb) return ok(res, { received: true });

    const raw = evt?.current_status ?? evt?.shipment_status ?? evt?.status ?? "";

    // A return pickup's AWB lives on the return, never on the order.
    const ret = await Return.findOne({ "pickup.awb": awb });
    if (ret) {
      const changed = await applyReturnCourierStatus(ret, raw);
      return ok(res, { received: true, return: ret._id, status: changed ? ret.status : undefined });
    }

    const order = await Order.findOne({ awb });
    if (!order) return ok(res, { received: true, found: false });

    // Shared with the tracking sync, so "IN TRANSIT", "Out For Delivery" etc.
    // map the same way everywhere and an order only ever moves forward.
    const changed = await applyCourierStatus(order, raw);
    await setShipmentFields(order._id, { lastSyncedAt: new Date() });
    if (changed) return ok(res, { received: true, status: order.status });

    return ok(res, { received: true });
  }),
);

// HMAC helper kept here in case the operator wants to script signatures locally.
export const _signRzpBody = (body, secret) =>
  createHmac("sha256", secret).update(body).digest("hex");

export default router;
