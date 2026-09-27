import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import Order, { Return } from "./order.model.js";
import { customerTracking } from "./order.service.js";

export const getTracking = asyncHandler(async (req, res) => {
  const order = await Order.findOne({ _id: req.params.id, userId: req.user.id });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");

  const ret = await Return.findOne({ orderId: order._id }).sort({ createdAt: -1 }).lean();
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
  });
});
