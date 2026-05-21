import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import Order from "./order.model.js";

export const getTracking = asyncHandler(async (req, res) => {
  const order = await Order.findOne({ _id: req.params.id, userId: req.user.id });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");

  return ok(res, {
    awb: order.awb,
    courier: order.courier,
    currentStatus: order.status,
    etaAt: order.expectedDeliveryAt,
    agent: order.deliveryAgent ?? null,
    currentLocation: null,
    timeline: order.timeline,
    externalTrackingUrl: order.awb ? `https://shiprocket.co/tracking/${order.awb}` : null,
  });
});
