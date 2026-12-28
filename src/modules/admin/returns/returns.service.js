import mongoose from "mongoose";
import { Return, Refund } from "../../order/order.model.js";
import Order from "../../order/order.model.js";
import User from "../../user/user.model.js";
import ApiError from "../../../utils/ApiError.js";
import logger from "../../../config/logger.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";
import { notifyReturnStatus } from "../../order/orderNotify.js";
import { courierLabel, trackingUrl } from "../../../services/couriers.js";
import {
  REFUNDABLE_RETURN_STATUSES,
  bookShiprocketPickup,
  defaultRefundMethod,
  markItemReceived,
  markPicked,
  refundedSoFar,
  refundReturn,
  restockReturn,
  setManualPickup,
  setReturnStatus,
  syncRefund,
} from "../../order/returnFlow.service.js";

/** Admin-panel wording per DB status. The row carries both code and label. */
const STATUS_LABELS = {
  requested: "Pending",
  approved: "Approved",
  picked: "Picked Up",
  item_received: "Item Received",
  received: "Refund Initiated",
  refunded: "Refunded",
  rejected: "Rejected",
};

// The list filter accepts DB codes (what the admin UI sends) and the older
// display labels, so a stale browser tab keeps working through a deploy.
const FILTER_TO_DB = {
  requested: "requested",
  pending: "requested",
  approved: "approved",
  picked: "picked",
  picked_up: "picked",
  item_received: "item_received",
  received: "received",
  "refund initiated": "received",
  refunded: "refunded",
  completed: "refunded",
  rejected: "rejected",
};

const round2 = (n) => Math.round(n * 100) / 100;

/** What the customer paid for the returned lines (after the order discount share). */
const itemsValue = (ret, order) => {
  if (!order) return 0;
  const gross = (ret.items ?? []).reduce((acc, it) => {
    const line = order.items?.find((o) => o._id === it.orderItemId);
    return acc + (line?.unitPrice ?? 0) * (it.qty ?? 0);
  }, 0);
  // Spread the order-level coupon discount proportionally so a full return of
  // a discounted order refunds what was charged, not the pre-discount price.
  const subtotal = order.subtotal || 0;
  const discountShare = subtotal > 0 ? (order.discount || 0) * (gross / subtotal) : 0;
  return round2(Math.max(0, gross - discountShare));
};

/** What the admin can do next, so the panel never offers an action the API rejects. */
const nextActions = (r, order, refund) => {
  const out = [];
  if (r.status === "requested") out.push("approve", "reject");
  if (r.status === "approved") {
    // A Test Mode order is never shipped, so no real courier is offered.
    if (!r.pickup?.awb && !order?.isTest) out.push("book_pickup");
    out.push("manual_pickup", "mark_picked", "mark_received");
    if (!r.pickup?.pickedAt) out.push("reject");
  }
  if (r.status === "picked") out.push("manual_pickup", "mark_received");
  if (REFUNDABLE_RETURN_STATUSES.includes(r.status) && order) out.push("refund");
  if (refund?.status === "pending") out.push("check_refund");
  if (!r.restocked && ["item_received", "received", "refunded"].includes(r.status)) out.push("restock");
  return out;
};

const toAdmin = async (r) => {
  const [user, order, refunds] = await Promise.all([
    User.findById(r.userId).select("name phone email").lean(),
    Order.findById(r.orderId).lean(),
    Refund.find({ returnId: r._id }).sort({ createdAt: -1 }).lean(),
  ]);
  const refund = refunds[0] ?? null;
  const items = (r.items ?? []).map((it) => {
    const orderItem = order?.items?.find((o) => o._id === it.orderItemId);
    return {
      orderItemId: it.orderItemId,
      productId: orderItem?.productId ?? null,
      name: orderItem?.name ?? "—",
      variant: orderItem?.variantLabel ?? null,
      imageUrl: orderItem?.thumbnail ?? null,
      qty: it.qty,
      unitPrice: orderItem?.unitPrice ?? 0,
    };
  });
  const expectedRefund = itemsValue(r, order);
  const alreadyRefunded = order ? await refundedSoFar(order._id) : 0;
  const p = r.pickup;
  return {
    id: r._id,
    orderId: r.orderId,
    orderNumber: order?.orderNumber ?? r.orderId,
    // Placed in admin Test Mode: no Shiprocket pickup, use the manual steps.
    isTest: Boolean(order?.isTest),
    customer: user?.name ?? order?.address?.name ?? "—",
    customerPhone: user?.phone ?? order?.address?.phone ?? "",
    customerEmail: user?.email ?? "",
    pickupAddress: order?.address
      ? [order.address.line1, order.address.line2, order.address.city, order.address.state, order.address.pincode]
          .filter(Boolean)
          .join(", ")
      : "",
    items,
    reason: r.reason,
    description: r.notes ?? null,
    status: r.status,
    statusLabel: r.status === "approved" && p?.awb ? "Pickup Scheduled" : (STATUS_LABELS[r.status] ?? r.status),
    paymentMethod: order?.payment?.method ?? null,
    paymentStatus: order?.payment?.status ?? null,
    // How a refund would be paid right now: back to the card/UPI via Razorpay,
    // or by hand for COD.
    refundMethod: order ? defaultRefundMethod(order) : "manual",
    orderTotal: order?.total ?? 0,
    maxRefundable: order ? Math.max(0, round2(order.total - alreadyRefunded)) : 0,
    // Amount actually refunded once a refund exists; the expected value before.
    refundAmount: refund && refund.status !== "failed" ? refund.amount : expectedRefund,
    expectedRefund,
    refund: refund
      ? {
          id: refund._id,
          amount: refund.amount,
          method: refund.method ?? null,
          status: refund.status,
          providerRefundId: refund.providerRefundId ?? null,
          reference: refund.reference ?? null,
          failureReason: refund.failureReason ?? null,
          createdAt: refund.createdAt,
          processedAt: refund.processedAt ?? null,
          bankReference: refund.bankReference ?? null,
          statusCheckedAt: refund.statusCheckedAt ?? null,
        }
      : null,
    refunds: refunds.map((x) => ({
      id: x._id,
      amount: x.amount,
      method: x.method,
      status: x.status,
      reference: x.reference ?? null,
      providerRefundId: x.providerRefundId ?? null,
      bankReference: x.bankReference ?? null,
      failureReason: x.failureReason ?? null,
      createdAt: x.createdAt,
      processedAt: x.processedAt ?? null,
    })),
    pickup: p
      ? {
          method: p.method,
          awb: p.awb ?? null,
          courier: p.courier ?? null,
          courierLabel: p.courierName || courierLabel(p.courier),
          trackingUrl: trackingUrl(p.courier, p.awb),
          courierStatus: p.courierStatus ?? null,
          shipmentId: p.shipmentId ?? null,
          scheduledAt: p.scheduledAt ?? null,
          pickedAt: p.pickedAt ?? null,
          deliveredAt: p.deliveredAt ?? null,
          lastSyncedAt: p.lastSyncedAt ?? null,
          error: p.error ?? null,
        }
      : null,
    restocked: Boolean(r.restocked),
    events: (r.events ?? []).map((e) => ({ code: e.code, label: e.label, note: e.note ?? null, at: e.at })),
    actions: nextActions(r, order, refund),
    requestedAt: r.createdAt,
    resolvedAt: r.status === "refunded" || r.status === "rejected" ? r.updatedAt : null,
    imagesUrls: r.photos ?? [],
  };
};

const hydrate = (docs) => Promise.all(docs.map(toAdmin));

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const filter = {};
  const wanted = FILTER_TO_DB[String(q.status ?? "").toLowerCase()];
  if (wanted) filter.status = wanted;

  if (q.search?.trim()) {
    const rx = new RegExp(q.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    const [orders, users] = await Promise.all([
      Order.find({ $or: [{ orderNumber: rx }, { "address.name": rx }] }).select("_id").limit(200).lean(),
      User.find({ $or: [{ name: rx }, { email: rx }] }).select("_id").limit(200).lean(),
    ]);
    filter.$or = [
      { _id: rx },
      { orderId: mongoose.trusted({ $in: orders.map((o) => o._id) }) },
      { userId: mongoose.trusted({ $in: users.map((u) => u._id) }) },
    ];
  }

  const [docs, total] = await Promise.all([
    Return.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    Return.countDocuments(filter),
  ]);
  return { data: await hydrate(docs), meta: buildMeta(page, limit, total) };
};

export const summary = async () => {
  const rows = await Return.aggregate([{ $group: { _id: "$status", c: { $sum: 1 } } }]);
  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);
  const refundAgg = await Refund.aggregate([
    { $match: { createdAt: { $gte: monthStart }, status: "processed" } },
    { $group: { _id: null, v: { $sum: "$amount" } } },
  ]);
  const out = { pending: 0, approved: 0, refundInitiated: 0, completed: 0, totalRefundedThisMonth: refundAgg[0]?.v ?? 0 };
  for (const r of rows) {
    if (r._id === "requested") out.pending += r.c;
    else if (["approved", "picked", "item_received"].includes(r._id)) out.approved += r.c;
    else if (r._id === "received") out.refundInitiated += r.c;
    else if (r._id === "refunded") out.completed += r.c;
  }
  return out;
};

const loadReturn = async (id) => {
  const r = await Return.findById(id);
  if (!r) throw ApiError.notFound("NOT_FOUND", "Return not found");
  return r;
};

const loadOrder = async (r) => {
  const order = await Order.findById(r.orderId);
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND", "Order for this return no longer exists");
  return order;
};

const assertStatus = (r, allowed, action) => {
  if (!allowed.includes(r.status)) {
    throw ApiError.conflict(
      "INVALID_RETURN_STATE",
      `Cannot ${action} a return that is ${STATUS_LABELS[r.status] ?? r.status}`,
    );
  }
};

const done = async (id, r, req, action, meta) => {
  await writeAudit({ req, action: `return.${action}`, resource: "return", resourceId: id, meta });
  return toAdmin((await Return.findById(r._id)).toObject());
};

export const getById = async (id) => toAdmin((await loadReturn(id)).toObject());

/**
 * Approve the request. `schedulePickup` books the Shiprocket reverse pickup
 * straight away; if that fails the return stays approved and the error is
 * shown on it, so the pickup can be retried or entered by hand.
 */
export const approve = async (id, body, req) => {
  const r = await loadReturn(id);
  assertStatus(r, ["requested"], "approve");
  const order = await loadOrder(r);
  await setReturnStatus(r, order, "approved", { note: body.note ?? null });
  let pickupError = null;
  if (body.schedulePickup) {
    try {
      await bookShiprocketPickup(r, order);
    } catch (err) {
      pickupError = err.message;
    }
  }
  const out = await done(id, r, req, "approve", { schedulePickup: Boolean(body.schedulePickup), pickupError });
  return { ...out, pickupError };
};

export const reject = async (id, { reason }, req) => {
  const r = await loadReturn(id);
  assertStatus(r, ["requested", "approved"], "reject");
  if (r.pickup?.pickedAt) {
    throw ApiError.conflict(
      "INVALID_RETURN_STATE",
      "The courier already collected these items. Receive and refund them instead.",
    );
  }
  r.status = "rejected";
  r.notes = reason;
  r.events.push({ code: "rejected", label: "Return Declined", note: reason, at: new Date() });
  await r.save();

  // Undo the "return in progress" state the request put the order into, so
  // the customer sees a normal delivered order again (and invoices/reviews
  // behave as for any delivered order).
  const order = await Order.findById(r.orderId);
  if (order && order.status === "returned") {
    order.status = "delivered";
    // Drop the return step but keep the original delivery time: it anchors
    // the 7-day return window.
    order.timeline = (order.timeline ?? []).filter((t) => t.code !== "returned");
    const step = order.timeline.find((t) => t.code === "delivered");
    if (step) step.active = true;
    await order.save();
  }

  await notifyReturnStatus(r, order);
  return done(id, r, req, "reject", { reason });
};

/** `{ method: "shiprocket" }` books it; `{ method: "manual", courier, awb }` records one. */
export const pickup = async (id, body, req) => {
  const r = await loadReturn(id);
  const order = await loadOrder(r);
  if (body.method === "shiprocket") await bookShiprocketPickup(r, order);
  else await setManualPickup(r, order, { courier: body.courier, awb: body.awb });
  return done(id, r, req, "pickup", body);
};

export const picked = async (id, req) => {
  const r = await loadReturn(id);
  await markPicked(r, await loadOrder(r), { note: "marked by admin" });
  return done(id, r, req, "picked");
};

export const received = async (id, { restock }, req) => {
  const r = await loadReturn(id);
  await markItemReceived(r, await loadOrder(r), { restock, note: "marked by admin" });
  return done(id, r, req, "received", { restock });
};

export const restock = async (id, req) => {
  const r = await loadReturn(id);
  assertStatus(r, ["item_received", "received", "refunded"], "restock");
  await restockReturn(r, await loadOrder(r));
  return done(id, r, req, "restock");
};

/**
 * Issue the refund. Online orders go back to the original payment through
 * Razorpay automatically; COD orders are paid by UPI/bank outside the system
 * and recorded here with the transfer reference.
 */
export const refund = async (id, body, req) => {
  const r = await loadReturn(id);
  const order = await loadOrder(r);
  const doc = await refundReturn(r, order, {
    amount: body.amount,
    method: body.method,
    reference: body.reference ?? null,
    idempotencyKey: body.idempotencyKey ?? null,
  });
  logger.info({ returnId: r._id, refundId: doc._id, method: doc.method, status: doc.status }, "return refund recorded");
  return done(id, r, req, "refund", { amount: body.amount, method: doc.method, reference: body.reference });
};

/** Ask Razorpay for the refund's current status (webhook fallback). */
export const refundStatus = async (id, req) => {
  const r = await loadReturn(id);
  const latest = await Refund.findOne({ returnId: r._id }).sort({ createdAt: -1 });
  if (!latest) throw ApiError.badRequest("NO_REFUND", "No refund has been issued for this return");
  await syncRefund(latest);
  return done(id, r, req, "refund_status");
};

/** Legacy "Mark completed" route: now checks the refund's real status. */
export const complete = (id, req) => refundStatus(id, req);
