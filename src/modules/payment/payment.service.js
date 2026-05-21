import ApiError from "../../utils/ApiError.js";
import Order, { Refund } from "../order/order.model.js";
import { verifySignature } from "../../services/razorpay.service.js";
import { createShipment } from "../../services/shiprocket.service.js";
import logger from "../../config/logger.js";

const advanceTimeline = (order, code, label) => {
  const entry = order.timeline.find((t) => t.code === code);
  if (entry) {
    entry.at = new Date();
    entry.done = true;
    entry.upcoming = false;
    entry.active = false;
  } else {
    order.timeline.push({ code, label, at: new Date(), done: true });
  }
};

export const verifyPayment = async (userId, body) => {
  const order = await Order.findOne({ _id: body.orderId, userId });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  if (order.payment.status === "paid") {
    throw ApiError.conflict("ORDER_ALREADY_PROCESSED", "Payment already processed");
  }
  if (order.payment.razorpayOrderId !== body.razorpayOrderId) {
    throw ApiError.badRequest("INVALID_ORDER", "Razorpay order mismatch");
  }

  const ok = verifySignature({
    orderId: body.razorpayOrderId,
    paymentId: body.razorpayPaymentId,
    signature: body.razorpaySignature,
  });
  if (!ok) throw ApiError.badRequest("INVALID_SIGNATURE", "Payment signature invalid");

  order.payment.status = "paid";
  order.payment.razorpayPaymentId = body.razorpayPaymentId;
  order.payment.razorpaySignature = body.razorpaySignature;
  order.payment.paidAt = new Date();
  order.status = "placed";
  advanceTimeline(order, "placed", "Order Placed");

  // Fire-and-forget shipment creation
  createShipment(order)
    .then(async ({ awb, courier }) => {
      order.awb = awb;
      order.courier = courier;
      await order.save();
    })
    .catch((err) => logger.error({ err, orderId: order._id }, "Shiprocket create failed"));

  await order.save();
  return {
    order: {
      id: order._id,
      status: order.status,
      payment: { status: order.payment.status, paidAt: order.payment.paidAt },
    },
  };
};

export const confirmCod = async (userId, { orderId, agreed }) => {
  if (!agreed) throw ApiError.badRequest("AGREEMENT_REQUIRED", "Customer must confirm COD terms");
  const order = await Order.findOne({ _id: orderId, userId });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  if (order.payment.method !== "cod") throw ApiError.conflict("NOT_COD", "Order is not COD");
  if (order.status === "pending_payment") order.status = "placed";
  await order.save();
  return { order: { id: order._id, status: order.status } };
};

export const cancelPayment = async (userId, { orderId, reason }) => {
  const order = await Order.findOne({ _id: orderId, userId });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  if (order.payment.status !== "pending") {
    throw ApiError.conflict("PAYMENT_NOT_PENDING", "Cannot cancel a non-pending payment");
  }
  order.payment.status = "cancelled";
  order.status = "cancelled";
  order.cancelReason = reason ?? "user_dismissed";
  await order.save();
  return { order: { id: order._id, status: order.status } };
};

export const getRefundStatus = async (userId, paymentId) => {
  const refund = await Refund.findOne({ paymentId }).lean();
  const order = await Order.findOne({ "payment._id": paymentId, userId }).lean();
  if (!order) throw ApiError.notFound("PAYMENT_NOT_FOUND");
  if (!refund) return { status: "none", amount: 0, expectedBy: null };
  return {
    status: refund.status,
    amount: refund.amount,
    expectedBy: refund.expectedBy,
  };
};
