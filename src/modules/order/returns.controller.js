import mongoose from "mongoose";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import Order, { Refund, Return } from "./order.model.js";
import { advanceTimeline } from "./timeline.util.js";
import { notifyReturnStatus } from "./orderNotify.js";
import { courierLabel, trackingUrl } from "../../services/couriers.js";
import { refundBankReference, refundLabel } from "./refundView.js";

const ELIGIBLE_RETURN_STATUSES = ["delivered"];
export const RETURN_WINDOW_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

/** Return states that still block a second request for the same order. */
export const OPEN_RETURN_STATUSES = ["requested", "approved", "picked", "item_received", "received", "refunded"];

/** Customer-facing wording for a return, shown on the order in the app. */
export const RETURN_STATUS_LABELS = {
  requested: "Return Requested",
  approved: "Return Approved",
  picked: "Return Picked Up",
  item_received: "Item Received",
  received: "Refund Initiated",
  // Razorpay has sent the money; the bank takes 5–7 working days to show it,
  // so the customer is never told it was "Refunded" (received).
  refunded: "Refund Processed",
  rejected: "Return Declined",
};

/** Customer label; an approved return reads "Pickup Scheduled" once it has an AWB. */
export const returnLabel = (r) =>
  r.status === "approved" && r.pickup?.awb ? "Pickup Scheduled" : (RETURN_STATUS_LABELS[r.status] ?? r.status);

/** The reverse pickup as the customer sees it, or null before one is booked. */
export const returnPickupView = (p) =>
  p?.awb
    ? {
        awb: p.awb,
        courier: p.courier ?? null,
        courierLabel: p.courierName || courierLabel(p.courier),
        trackingUrl: trackingUrl(p.courier, p.awb),
        scheduledAt: p.scheduledAt ?? null,
        pickedAt: p.pickedAt ?? null,
        deliveredAt: p.deliveredAt ?? null,
      }
    : null;

/** True while a return is live — the order's tracking then follows the return parcel. */
export const isReturnActive = (r) => Boolean(r) && r.status !== "rejected";

export const returnSummary = (r, refund = null) =>
  r
    ? {
        id: r._id,
        status: r.status,
        statusLabel: returnLabel(r),
        reason: r.reason,
        notes: r.notes ?? null,
        items: r.items,
        pickup: returnPickupView(r.pickup),
        refund: refund
          ? {
              amount: refund.amount,
              method: refund.method,
              status: refund.status,
              reference: refund.reference ?? null,
              expectedBy: refund.expectedBy ?? null,
              processedAt: refund.processedAt ?? null,
              label: refundLabel(refund),
              bankReference: refundBankReference(refund),
            }
          : null,
        events: (r.events ?? []).map((e) => ({ code: e.code, label: e.label, at: e.at })),
        requestedAt: r.createdAt,
        updatedAt: r.updatedAt,
      }
    : null;

/** When the order was delivered, from its timeline; updatedAt as a fallback. */
export const deliveredAt = (order) =>
  order.timeline?.find((t) => t.code === "delivered" && t.at)?.at ?? order.updatedAt;

/** Last moment a return can be requested, or null when the order is not delivered. */
export const returnWindowEndsAt = (order) => {
  if (order?.status !== "delivered") return null;
  const at = deliveredAt(order);
  return at ? new Date(new Date(at).getTime() + RETURN_WINDOW_DAYS * DAY_MS) : null;
};

/**
 * Contract C `canReturn`: delivered, inside the return window, and no open
 * return. `latestReturn` is the order's most recent return (any status).
 * Mirrors the checks requestReturn makes, so the app never shows a button the
 * API refuses.
 */
export const canRequestReturn = (order, latestReturn = null) => {
  if (!ELIGIBLE_RETURN_STATUSES.includes(order?.status)) return false;
  const ends = returnWindowEndsAt(order);
  if (ends && Date.now() > ends.getTime()) return false;
  return !(latestReturn && OPEN_RETURN_STATUSES.includes(latestReturn.status));
};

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
    events: [{ code: "requested", label: RETURN_STATUS_LABELS.requested, at: new Date() }],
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
  const refund = await Refund.findOne({ returnId: doc._id }).sort({ createdAt: -1 }).lean();
  return ok(res, {
    ...returnSummary(doc, refund),
    orderId: doc.orderId,
    photos: doc.photos,
    createdAt: doc.createdAt,
  });
});
