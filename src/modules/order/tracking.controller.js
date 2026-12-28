import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import Order, { Refund, Return } from "./order.model.js";
import { CANCELLABLE, STATUS_LABELS, customerTracking } from "./order.service.js";
import { findUnpaidOrder } from "./checkout.service.js";
import { canRequestReturn, returnLabel } from "./returns.controller.js";
import { customerRefundView } from "./refundView.js";

export const getTracking = asyncHandler(async (req, res) => {
  const order =
    (await Order.findOne({ _id: req.params.id, userId: req.user.id })) ??
    (await findUnpaidOrder(req.user.id, req.params.id));
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");

  const [ret, refund] = await Promise.all([
    Return.findOne({ orderId: order._id }).sort({ createdAt: -1 }).lean(),
    Refund.findOne({ orderId: order._id }).sort({ createdAt: -1 }).lean(),
  ]);
  // The return pickup while a return is live, the outbound parcel otherwise.
  const tr = customerTracking(order, ret);

  return ok(res, {
    trackingFor: tr.trackingFor,
    awb: tr.awb,
    courier: tr.courier,
    // Display name for the app; the raw key is an internal identifier.
    courierLabel: tr.courierLabel,
    currentStatus: order.status,
    etaAt: order.expectedDeliveryAt,
    agent: order.deliveryAgent ?? null,
    currentLocation: null,
    timeline: order.timeline,
    // Built from the courier the parcel actually shipped with. This used to be
    // hardcoded to Shiprocket for every order, which sent customers to a
    // tracking page that had never heard of their AWB — indistinguishable, from
    // their side, from a lost parcel. Null when the courier is unset or has no
    // linkable page, and the app then shows the AWB on its own.
    externalTrackingUrl: tr.trackingUrl,
    // Same server-computed flags as the order detail, so the tracking screen
    // can offer "Cancel order" while the order is still cancellable (the
    // customer lands here straight after paying).
    orderId: order._id,
    orderNumber: order.orderNumber,
    statusLabel:
      (order.status === "returned" && ret && returnLabel(ret)) || (STATUS_LABELS[order.status] ?? order.status),
    paymentMethod: order.payment?.method ?? null,
    canCancel: CANCELLABLE.includes(order.status),
    canReturn: canRequestReturn(order, ret),
    refund: customerRefundView(refund),
  });
});
