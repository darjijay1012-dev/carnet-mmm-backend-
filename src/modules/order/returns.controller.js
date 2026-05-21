import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import Order, { Return } from "./order.model.js";

const ELIGIBLE_RETURN_STATUSES = ["delivered"];

export const requestReturn = asyncHandler(async (req, res) => {
  const order = await Order.findOne({ _id: req.params.id, userId: req.user.id });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  if (!ELIGIBLE_RETURN_STATUSES.includes(order.status)) {
    throw ApiError.conflict("RETURN_NOT_ALLOWED", "This order is not eligible for return");
  }

  const itemIds = new Set(order.items.map((i) => i._id));
  for (const it of req.body.items) {
    if (!itemIds.has(it.orderItemId)) {
      throw ApiError.badRequest("INVALID_ITEM", "An item is not part of this order");
    }
  }

  const doc = await Return.create({
    orderId: order._id,
    userId: req.user.id,
    items: req.body.items,
    reason: req.body.reason,
    notes: req.body.notes ?? null,
    photos: req.body.photos ?? [],
    status: "requested",
  });

  return created(res, { id: doc._id, status: doc.status, requestedAt: doc.createdAt });
});

export const getReturn = asyncHandler(async (req, res) => {
  const doc = await Return.findOne({
    _id: req.params.returnId,
    orderId: req.params.id,
    userId: req.user.id,
  });
  if (!doc) throw ApiError.notFound("RETURN_NOT_FOUND");
  return ok(res, {
    id: doc._id,
    orderId: doc.orderId,
    items: doc.items,
    reason: doc.reason,
    notes: doc.notes,
    photos: doc.photos,
    status: doc.status,
    createdAt: doc.createdAt,
    updatedAt: doc.updatedAt,
  });
});
