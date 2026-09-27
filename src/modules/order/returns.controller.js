import mongoose from "mongoose";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import Order, { Return } from "./order.model.js";
import { advanceTimeline } from "./timeline.util.js";
import { notifyReturnStatus } from "./orderNotify.js";

const ELIGIBLE_RETURN_STATUSES = ["delivered"];
const RETURN_WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Return states that still block a second request for the same order. */
export const OPEN_RETURN_STATUSES = ["requested", "approved", "picked", "received", "refunded"];

/** Customer-facing wording for a return, shown on the order in the app. */
export const RETURN_STATUS_LABELS = {
  requested: "Return Requested",
  approved: "Return Approved",
  picked: "Return Picked Up",
  received: "Refund Initiated",
  refunded: "Refunded",
  rejected: "Return Declined",
};

export const returnSummary = (r) =>
  r
    ? {
        id: r._id,
        status: r.status,
        statusLabel: RETURN_STATUS_LABELS[r.status] ?? r.status,
        reason: r.reason,
        notes: r.notes ?? null,
        items: r.items,
        requestedAt: r.createdAt,
        updatedAt: r.updatedAt,
      }
    : null;

/** When the order was delivered, from its timeline; updatedAt as a fallback. */
const deliveredAt = (order) =>
  order.timeline?.find((t) => t.code === "delivered" && t.at)?.at ?? order.updatedAt;

export const requestReturn = asyncHandler(async (req, res) => {
  const order = await Order.findOne({ _id: req.params.id, userId: req.user.id });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND", "Order not found");
  if (!ELIGIBLE_RETURN_STATUSES.includes(order.status)) {
    throw ApiError.conflict(
      "RETURN_NOT_ALLOWED",
      order.status === "returned"
        ? "A return has already been requested for this order"
        : "Returns can be requested only after the order is delivered",
    );
  }

  const delivered = deliveredAt(order);
  if (delivered && Date.now() - new Date(delivered).getTime() > RETURN_WINDOW_DAYS * DAY_MS) {
    throw ApiError.conflict(
      "RETURN_WINDOW_CLOSED",
      `Returns are accepted within ${RETURN_WINDOW_DAYS} days of delivery`,
    );
  }

  const existing = await Return.findOne({
    orderId: order._id,
    status: mongoose.trusted({ $in: OPEN_RETURN_STATUSES }),
  }).lean();
  if (existing) {
    throw ApiError.conflict("RETURN_EXISTS", "A return has already been requested for this order");
  }

  // Accept either the order line id or (legacy clients) the product id.
  const items = [];
  for (const it of req.body.items) {
    const line =
      order.items.find((i) => i._id === it.orderItemId) ??
      order.items.find((i) => i.productId === it.orderItemId);
    if (!line) throw ApiError.badRequest("INVALID_ITEM", "An item is not part of this order");
    const qty = it.qty ?? line.qty;
    if (qty > line.qty) {
      throw ApiError.badRequest("INVALID_QTY", `You can return at most ${line.qty} of ${line.name}`);
    }
    if (items.some((x) => x.orderItemId === line._id)) continue;
    items.push({ orderItemId: line._id, qty });
  }

  const doc = await Return.create({
    orderId: order._id,
    userId: req.user.id,
    items,
    reason: req.body.reason,
    notes: req.body.notes || null,
    photos: req.body.photos ?? [],
    status: "requested",
  });

  // `returned` is the order's "return in progress" state: it moves the order to
  // the Returns tab in the app and to "Return Requested" in the admin panel. A
  // rejected return moves it back to delivered (admin returns.service).
  order.status = "returned";
  advanceTimeline(order, "returned", { note: "requested" });
  const step = order.timeline.find((t) => t.code === "returned");
  if (step) step.label = "Return Requested";
  await order.save();

  await notifyReturnStatus(doc, order);

  return created(res, returnSummary(doc));
});

export const getReturn = asyncHandler(async (req, res) => {
  const doc = await Return.findOne({
    _id: req.params.returnId,
    orderId: req.params.id,
    userId: req.user.id,
  });
  if (!doc) throw ApiError.notFound("RETURN_NOT_FOUND");
  return ok(res, {
    ...returnSummary(doc),
    orderId: doc.orderId,
    photos: doc.photos,
    createdAt: doc.createdAt,
  });
});
