import mongoose from "mongoose";
import { Return, Refund } from "../../order/order.model.js";
import Order from "../../order/order.model.js";
import User from "../../user/user.model.js";
import ApiError from "../../../utils/ApiError.js";
import logger from "../../../config/logger.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";
import { createRefund } from "../../../services/razorpay.service.js";
import { notifyReturnStatus } from "../../order/orderNotify.js";

/** Admin-panel wording per DB status. The row carries both code and label. */
const STATUS_LABELS = {
  requested: "Pending",
  approved: "Approved",
  picked: "Picked Up",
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

const toAdmin = async (r) => {
  const [user, order, refund] = await Promise.all([
    User.findById(r.userId).select("name phone email").lean(),
    Order.findById(r.orderId).lean(),
    Refund.findOne({ returnId: r._id }).sort({ createdAt: -1 }).lean(),
  ]);
  const items = (r.items ?? []).map((it) => {
    const orderItem = order?.items?.find((o) => o._id === it.orderItemId);
    return {
      orderItemId: it.orderItemId,
      productId: orderItem?.productId ?? null,
      name: orderItem?.name ?? "—",
      imageUrl: orderItem?.thumbnail ?? null,
      qty: it.qty,
      unitPrice: orderItem?.unitPrice ?? 0,
    };
  });
  const expectedRefund = itemsValue(r, order);
  return {
    id: r._id,
    orderId: r.orderId,
    orderNumber: order?.orderNumber ?? r.orderId,
    customer: user?.name ?? order?.address?.name ?? "—",
    customerPhone: user?.phone ?? order?.address?.phone ?? "",
    customerEmail: user?.email ?? "",
    items,
    reason: r.reason,
    description: r.notes ?? null,
    status: r.status,
    statusLabel: STATUS_LABELS[r.status] ?? r.status,
    paymentMethod: order?.payment?.method ?? null,
    // Amount actually refunded once a refund exists; the expected value before.
    refundAmount: refund?.amount ?? expectedRefund,
    expectedRefund,
    refund: refund
      ? {
          id: refund._id,
          amount: refund.amount,
          method: refund.method ?? null,
          status: refund.status,
          providerRefundId: refund.providerRefundId ?? null,
        }
      : null,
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
    else if (r._id === "approved" || r._id === "picked") out.approved += r.c;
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

const assertStatus = (r, allowed, action) => {
  if (!allowed.includes(r.status)) {
    throw ApiError.conflict(
      "INVALID_RETURN_STATE",
      `Cannot ${action} a return that is ${STATUS_LABELS[r.status] ?? r.status}`,
    );
  }
};

export const approve = async (id, body, req) => {
  const r = await loadReturn(id);
  assertStatus(r, ["requested"], "approve");
  r.status = "approved";
  await r.save();
  const order = await Order.findById(r.orderId);
  await notifyReturnStatus(r, order);
  await writeAudit({ req, action: "return.approve", resource: "return", resourceId: id, after: body });
  return toAdmin(r.toObject());
};

export const reject = async (id, { reason }, req) => {
  const r = await loadReturn(id);
  assertStatus(r, ["requested", "approved"], "reject");
  r.status = "rejected";
  r.notes = reason;
  await r.save();

  // Undo the "return in progress" state the request put the order into, so
  // the customer sees a normal delivered order again (and invoices/reviews
  // behave as for any delivered order).
  const order = await Order.findById(r.orderId);
  if (order && order.status === "returned") {
    order.status = "delivered";
    // Drop the return step but keep the original delivery time — it anchors
    // the 7-day return window.
    order.timeline = (order.timeline ?? []).filter((t) => t.code !== "returned");
    const step = order.timeline.find((t) => t.code === "delivered");
    if (step) step.active = true;
    await order.save();
  }

  await notifyReturnStatus(r, order);
  await writeAudit({ req, action: "return.reject", resource: "return", resourceId: id, meta: { reason } });
  return toAdmin(r.toObject());
};

/**
 * Issue the refund for an approved return.
 *
 * `razorpay` sends the money back to the original online payment through the
 * Razorpay Refunds API. A COD order has no online payment to reverse, so it
 * must be refunded outside the system (UPI/bank) and recorded as `manual`.
 */
export const refund = async (id, body, req) => {
  const r = await loadReturn(id);

  if (body.idempotencyKey) {
    const prior = await Refund.findOne({ idempotencyKey: body.idempotencyKey }).lean();
    if (prior) return { id: prior._id, returnId: r._id, amount: prior.amount, status: prior.status };
  }
  assertStatus(r, ["approved", "picked"], "refund");

  const order = await Order.findById(r.orderId);
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND", "Order for this return no longer exists");

  const alreadyRefunded = (
    await Refund.find({ orderId: order._id, status: mongoose.trusted({ $ne: "failed" }) }).lean()
  ).reduce((acc, x) => acc + (x.amount ?? 0), 0);
  const refundable = round2(order.total - alreadyRefunded);
  if (body.amount > refundable) {
    throw ApiError.badRequest(
      "REFUND_TOO_LARGE",
      `At most ₹${refundable} can be refunded on this order`,
    );
  }

  let method = body.method;
  const paidOnline = order.payment?.method === "online" && order.payment?.razorpayPaymentId;
  if (method === "razorpay" && !paidOnline) {
    if (order.payment?.method === "cod") {
      throw ApiError.badRequest(
        "REFUND_METHOD_UNAVAILABLE",
        "This was a Cash on Delivery order. Refund the customer by UPI/bank transfer and record it as a manual refund.",
      );
    }
    throw ApiError.badRequest(
      "REFUND_METHOD_UNAVAILABLE",
      "No captured online payment found for this order. Record the refund as manual instead.",
    );
  }

  let providerRefundId = null;
  let status = "processed";
  if (method === "razorpay") {
    const rzp = await createRefund({
      paymentId: order.payment.razorpayPaymentId,
      amountInPaise: Math.round(body.amount * 100),
      notes: { returnId: r._id, orderNumber: order.orderNumber },
    });
    providerRefundId = rzp?.id ?? null;
    status = rzp?.status === "processed" ? "processed" : "pending";
  }

  const refundDoc = await Refund.create({
    paymentId: order.payment?._id ?? `pmt_${order._id}`,
    orderId: order._id,
    returnId: r._id,
    amount: body.amount,
    method,
    status,
    providerRefundId,
    idempotencyKey: body.idempotencyKey ?? null,
    expectedBy: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });

  r.status = "received"; // Refund Initiated
  await r.save();

  await notifyReturnStatus(r, order, { amount: body.amount });
  await writeAudit({ req, action: "return.refund", resource: "return", resourceId: id, meta: body });
  logger.info({ returnId: r._id, refundId: refundDoc._id, method, status }, "return refund recorded");
  return { id: refundDoc._id, returnId: r._id, amount: refundDoc.amount, status: refundDoc.status, method };
};

export const complete = async (id, req) => {
  const r = await loadReturn(id);
  assertStatus(r, ["received"], "complete");
  r.status = "refunded";
  await r.save();
  await Refund.updateMany({ returnId: r._id, status: "pending" }, { $set: { status: "processed" } });

  const order = await Order.findById(r.orderId);
  if (order) {
    const refunded = (await Refund.find({ orderId: order._id, status: "processed" }).lean()).reduce(
      (acc, x) => acc + (x.amount ?? 0),
      0,
    );
    // Only a full refund flips the payment; a partial return leaves it paid.
    if (refunded >= order.total - 0.01) {
      order.payment.status = "refunded";
      order.payment.refundedAt = new Date();
      await order.save();
    }
  }

  await notifyReturnStatus(r, order);
  await writeAudit({ req, action: "return.complete", resource: "return", resourceId: id });
  return toAdmin(r.toObject());
};
