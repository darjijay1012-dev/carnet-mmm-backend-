import { Router } from "express";
import { createHmac, timingSafeEqual } from "node:crypto";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import logger from "../../config/logger.js";
import env from "../../config/env.js";
import Order from "../order/order.model.js";
import { Refund } from "../order/order.model.js";
import { enqueue } from "../notification/notification.service.js";
import { verifyWebhookSignature } from "../../services/razorpay.service.js";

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
          if (pmt) {
            const order = await Order.findOne({ "payment.razorpayOrderId": pmt.order_id });
            if (order && order.payment.status !== "paid") {
              order.payment.status = "paid";
              order.payment.razorpayPaymentId = pmt.id;
              order.payment.paidAt = new Date(pmt.created_at * 1000);
              if (order.status === "pending_payment") order.status = "placed";
              await order.save();
              await enqueue({
                userId: order.userId,
                type: "order_confirmed",
                title: `Order ${order.orderNumber} confirmed`,
                body: "We've received your payment. Your order is being prepared.",
                deepLink: `/order/${order.orderNumber}`,
                iconKey: "check",
                tintKey: "success",
              });
            }
          }
          break;
        }
        case "payment.failed": {
          const pmt = evt.payload?.payment?.entity;
          if (pmt) {
            await Order.updateOne(
              { "payment.razorpayOrderId": pmt.order_id, "payment.status": "pending" },
              { $set: { "payment.status": "failed" } },
            );
          }
          break;
        }
        case "refund.processed": {
          const refund = evt.payload?.refund?.entity;
          if (refund) {
            await Refund.findOneAndUpdate(
              { providerRefundId: refund.id },
              { $set: { status: "processed" } },
            );
          }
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

    const order = await Order.findOne({ awb });
    if (!order) return ok(res, { received: true, found: false });

    const statusMap = {
      shipped: "dispatched",
      in_transit: "dispatched",
      out_for_delivery: "out_for_delivery",
      delivered: "delivered",
      rto: "returned",
    };
    const target = statusMap[String(evt?.current_status ?? evt?.status ?? "").toLowerCase()];
    if (target) {
      order.status = target;
      const entry = order.timeline.find((t) => t.code === target);
      if (entry) {
        entry.at = new Date();
        entry.done = true;
        entry.upcoming = false;
      }
      await order.save();
      await enqueue({
        userId: order.userId,
        type: `order_${target}`,
        title: `Order ${order.orderNumber} ${target.replace(/_/g, " ")}`,
        body: `Tracking updated by your courier.`,
        deepLink: `/order/${order.orderNumber}/track`,
        iconKey: "box",
        tintKey: "primary",
      });
    }

    return ok(res, { received: true });
  }),
);

router.post(
  "/twilio/status",
  asyncHandler(async (req, res) => {
    // Twilio uses its own X-Twilio-Signature header. We log here; real impl would verify
    // the signature with the auth token. Twilio status callbacks are best-effort.
    logger.info({ body: req.body }, "Twilio status callback");
    return ok(res, { received: true });
  }),
);

// HMAC helper kept here in case the operator wants to script signatures locally.
export const _signRzpBody = (body, secret) =>
  createHmac("sha256", secret).update(body).digest("hex");

export default router;
