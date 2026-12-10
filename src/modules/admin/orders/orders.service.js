import mongoose from "mongoose";
import Order, { Refund, Return } from "../../order/order.model.js";
import Product from "../../product/product.model.js";
import User from "../../user/user.model.js";
import ApiError from "../../../utils/ApiError.js";
import logger from "../../../config/logger.js";
import { advanceTimeline } from "../../order/timeline.util.js";
import {
  ensureInvoice,
  getInvoicePdf,
  buildInvoiceHtml,
  emailInvoice,
  invoiceBlockReason,
  invoiceBlockMessage,
} from "../../order/invoice.service.js";
import { notifyOrderStatus } from "../../order/orderNotify.js";
import { writeAudit } from "../models/auditLog.model.js";
import { buildMeta, parsePagination, parseSort } from "../admin.response.js";
import {
  ORDER_STATUS_FROM_DB,
  ORDER_STATUS_TO_DB,
  PAYMENT_METHOD_FROM_DB,
  PAYMENT_METHOD_TO_DB,
} from "../admin.mappers.js";
import { courierLabel, trackingUrl } from "../../../services/couriers.js";
import { autoShip, cancelShipment, labelFor, setShipmentFields, shipOrder } from "../../order/shipping.service.js";
import { schedulePickup } from "../../../services/shiprocket.service.js";
import { refundCancelledOrder } from "../../order/order.service.js";
import { refundedSoFar, settleRefund } from "../../order/returnFlow.service.js";
import { OPEN_RETURN_STATUSES, returnLabel, returnPickupView } from "../../order/returns.controller.js";
import { releaseCouponUsage } from "../../coupon/coupon.service.js";

/**
 * While a customer's return is open the order's status belongs to the return
 * flow (Returns page); editing it here would desync the two. And "Return
 * Requested" can't be set by hand: it has no return request behind it.
 */
const assertStatusEditable = async (doc, target) => {
  if (doc.status === target) return;
  const open = await Return.findOne({
    orderId: doc._id,
    status: mongoose.trusted({ $in: OPEN_RETURN_STATUSES.filter((s) => s !== "refunded") }),
  }).lean();
  if (open) {
    throw ApiError.conflict(
      "RETURN_IN_PROGRESS",
      "This order has an open return. Manage pickup and refund from the Returns page.",
    );
  }
  if (target === "returned") {
    throw ApiError.badRequest(
      "VALIDATION_ERROR",
      "Returns are raised by the customer from the app, then handled on the Returns page.",
    );
  }
};

/**
 * Cancel side effects shared by every admin cancel path: restock the items and
 * refund a paid online order in full (to the original payment, via Razorpay).
 * Call before saving the cancelled status, so a failed refund stops the cancel.
 */
const cancelEffects = async (doc, reason) => {
  const refund = await refundCancelledOrder(doc, reason);
  for (const item of doc.items ?? []) {
    const update = item.variantId
      ? Product.updateOne({ _id: item.productId, "variants._id": item.variantId }, { $inc: { "variants.$.stock": item.qty } })
      : Product.updateOne({ _id: item.productId }, { $inc: { stock: item.qty } });
    // eslint-disable-next-line no-await-in-loop
    await update;
  }
  // A cancelled order never completed, so its coupon goes back to the customer.
  await releaseCouponUsage(doc._id).catch(() => {});
  return refund;
};

const adminPaymentMethod = (payment) =>
  PAYMENT_METHOD_FROM_DB(payment?.method, payment?.gatewayMethod);

const toOrder = (o) => ({
  id: o.orderNumber ?? o._id,
  internalId: o._id,
  orderType: o.orderType ?? "regular",
  bulk: o.bulk ?? null,
  deliveryBreakdown: o.deliveryBreakdown ?? null,
  customer: o.address?.name ?? "—",
  customerPhone: o.address?.phone ?? "",
  customerEmail: o.address?.email ?? "",
  city: o.address?.city ?? "",
  address: [o.address?.line1, o.address?.line2, o.address?.city, o.address?.state, o.address?.pincode]
    .filter(Boolean)
    .join(", "),
  items: (o.items ?? []).map((it) => ({
    productId: it.productId,
    name: it.name,
    variant: it.variantLabel,
    qty: it.qty,
    unitPrice: it.unitPrice,
    total: it.lineTotal,
    imageUrl: it.thumbnail,
  })),
  itemCount: (o.items ?? []).reduce((acc, it) => acc + it.qty, 0),
  total: o.total,
  deliveryCharge: o.delivery,
  discount: o.discount,
  paymentMethod: adminPaymentMethod(o.payment),
  razorpayId: o.payment?.razorpayPaymentId ?? null,
  status: ORDER_STATUS_FROM_DB[o.status] ?? "Placed",
  date: o.placedAt ?? o.createdAt,
  awb: o.awb,
  courier: o.courier ?? null,
  courierLabel: courierLabel(o.courier),
  trackingUrl: trackingUrl(o.courier, o.awb),
  agent: o.deliveryAgent?.name ?? null,
  expectedDeliveryAt: o.expectedDeliveryAt ?? null,
  zone: o.zone ?? "—",
  timeline: (o.timeline ?? []).map((t) => ({
    action: t.label,
    timestamp: t.at,
    by: "System",
  })),
  internalNote: o.internalNote ?? null,
  shipment: o.shipment
    ? {
        shiprocketOrderId: o.shipment.shiprocketOrderId ?? null,
        shipmentId: o.shipment.shipmentId ?? null,
        labelUrl: o.shipment.labelUrl ?? null,
        pickupScheduledAt: o.shipment.pickupScheduledAt ?? null,
        cancelledAt: o.shipment.cancelledAt ?? null,
        lastSyncedAt: o.shipment.lastSyncedAt ?? null,
        error: o.shipment.error ?? null,
      }
    : null,
  invoiceAvailable: invoiceBlockReason(o) === null,
  invoiceUnavailableReason: invoiceBlockReason(o),
  invoiceNumber: o.invoice?.number ?? null,
  paymentStatus: o.payment?.status ?? null,
  // Admin Test Mode order; `testGateway` = paid with Razorpay test keys (no real money).
  isTest: Boolean(o.isTest),
  testGateway: o.payment?.gatewayMode === "test",
  returnRequest: null,
});

const buildFilter = (q) => {
  const f = {};
  if (q.type === "bulk") f.orderType = "bulk";
  // Orders placed before bulk checkout have no orderType field.
  if (q.type === "regular") f.orderType = mongoose.trusted({ $ne: "bulk" });
  if (q.status && q.status !== "All") {
    f.status = ORDER_STATUS_TO_DB[q.status];
  }
  if (q.paymentMethod && q.paymentMethod !== "All") {
    f["payment.method"] = PAYMENT_METHOD_TO_DB(q.paymentMethod);
  }
  if (q.city) f["address.city"] = new RegExp(`^${q.city.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
  if (q.dateFrom || q.dateTo) {
    f.placedAt = {};
    if (q.dateFrom) f.placedAt.$gte = new Date(q.dateFrom);
    if (q.dateTo) {
      // "2026-03-01" means the whole of that day, not its first instant.
      const to = new Date(q.dateTo);
      if (/^\d{4}-\d{2}-\d{2}$/.test(q.dateTo)) {
        to.setUTCDate(to.getUTCDate() + 1);
        f.placedAt.$lt = to;
      } else {
        f.placedAt.$lte = to;
      }
    }
  }
  if (q.search) {
    const r = new RegExp(q.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    f.$or = [
      { orderNumber: r },
      { "address.name": r },
      { "address.phone": r },
      { "address.city": r },
    ];
  }
  return f;
};

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const sort = parseSort(q.sort, { date: "placedAt", total: "total" }, { placedAt: -1 });
  const filter = buildFilter(q);
  const [docs, total] = await Promise.all([
    Order.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);
  return { data: docs.map(toOrder), meta: buildMeta(page, limit, total) };
};

export const counts = async () => {
  const rows = await Order.aggregate([{ $group: {
    _id: "$status",
    count: { $sum: 1 },
    bulk: { $sum: { $cond: [{ $eq: ["$orderType", "bulk"] }, 1, 0] } },
  } }]);
  const out = {
    All: 0,
    bulk: 0,
    Placed: 0,
    Confirmed: 0,
    Packed: 0,
    Dispatched: 0,
    "Out for Delivery": 0,
    Delivered: 0,
    Cancelled: 0,
    "Return Requested": 0,
  };
  for (const r of rows) {
    const k = ORDER_STATUS_FROM_DB[r._id];
    if (k && out[k] !== undefined) out[k] += r.count;
    out.All += r.count;
    out.bulk += r.bulk;
  }
  return out;
};

const findOrderByAnyId = async (id) =>
  Order.findOne({ $or: [{ _id: id }, { orderNumber: id }] });

/**
 * Generate the invoice as soon as an order is confirmed, so the PDF exists
 * before the customer asks for it.
 *
 * Never allowed to fail the status transition: confirming an order is the
 * business-critical operation, issuing its invoice is not. On failure the route
 * falls through to lazy generation on first download.
 */
const issueInvoiceOnConfirm = async (doc) => {
  // Unpaid orders wait: the invoice is issued lazily on first download once
  // payment is in (see invoiceBlockReason).
  if (doc.status !== "confirmed" || doc.invoice?.generated || invoiceBlockReason(doc)) return;
  try {
    await ensureInvoice(doc);
  } catch (err) {
    logger.error(
      { err, orderId: doc._id },
      "invoice generation failed on confirm; will retry lazily on first download",
    );
  }
};

/**
 * A cancelled, paid online order with money still unrefunded and no refund in
 * flight: the money is still with the store, so offer to send it again.
 *
 * Covers a cancellation refund that Razorpay rejected (a failed refund record
 * exists) and a refund that never got a record at all — e.g. the automatic
 * refund of a late bulk payment that the gateway refused outright. A normal
 * cancel refunds before it cancels, so it never lands here otherwise.
 * refundedSoFar counts pending refunds, so an in-flight one blocks a retry.
 */
const canRetryCancelRefund = async (doc) => {
  if (doc.status !== "cancelled" || doc.payment?.method !== "online" || doc.payment?.status !== "paid") return false;
  if (!doc.payment?.razorpayPaymentId) return false;
  return (await refundedSoFar(doc._id)) < doc.total - 0.01;
};

/** Retry the full refund of a cancelled order after Razorpay rejected it. */
export const retryRefund = async (id, req) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  if (!(await canRetryCancelRefund(doc))) {
    throw ApiError.conflict(
      "NOTHING_TO_RETRY",
      "This order has no failed cancellation refund to retry (or a refund is already in progress).",
    );
  }
  const result = await refundCancelledOrder(doc, doc.cancelReason ?? "Cancelled");
  if (result?.settled) await settleRefund(result.doc);
  await writeAudit({
    req,
    action: "order.refund_retry",
    resource: "order",
    resourceId: doc._id,
    meta: { refundId: result?.doc?._id ?? null, amount: result?.doc?.amount ?? null },
  });
  return getById(doc._id);
};

export const getById = async (id) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  const out = toOrder(doc.toObject());
  // Every refund on the order (cancellation and returns), newest first, so a
  // failed one is visible here and can be retried.
  const refunds = await Refund.find({ orderId: doc._id }).sort({ createdAt: -1 }).lean();
  out.refunds = refunds.map((r) => ({
    id: r._id,
    amount: r.amount,
    method: r.method ?? null,
    status: r.status,
    reason: r.reason ?? null,
    failureReason: r.failureReason ?? null,
    providerRefundId: r.providerRefundId ?? null,
    createdAt: r.createdAt,
    processedAt: r.processedAt ?? null,
    bankReference: r.bankReference ?? null,
    statusCheckedAt: r.statusCheckedAt ?? null,
  }));
  out.canRetryRefund = await canRetryCancelRefund(doc);
  const ret = await Return.findOne({ orderId: doc._id }).sort({ createdAt: -1 }).lean();
  if (ret) {
    out.returnRequest = {
      id: ret._id,
      status: ret.status,
      statusLabel: returnLabel(ret),
      reason: ret.reason,
      requestedAt: ret.createdAt,
      pickup: returnPickupView(ret.pickup),
    };
  }
  // The address snapshot carries no email; the account does. Used as the
  // default recipient for the invoice email.
  if (!out.customerEmail) {
    const user = await User.findById(doc.userId).select("email").lean();
    out.customerEmail = user?.email ?? "";
  }
  return out;
};

export const updateStatus = async (id, body, req) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  const before = doc.toObject();
  const target = ORDER_STATUS_TO_DB[body.status];
  await assertStatusEditable(doc, target);
  if (target === "cancelled" && before.status === "delivered") {
    throw ApiError.badRequest("INVALID_STATE", "Delivered orders cannot be cancelled");
  }
  const refund = target === "cancelled" && before.status !== "cancelled"
    ? await cancelEffects(doc, body.note || "Cancelled by store")
    : null;
  doc.status = target;
  if (body.awb) doc.awb = body.awb;
  if (body.courier) doc.courier = body.courier;
  if (body.agent) {
    doc.deliveryAgent = doc.deliveryAgent ?? {};
    doc.deliveryAgent.name = body.agent;
  }
  if (body.eta) doc.expectedDeliveryAt = new Date(body.eta);
  advanceTimeline(doc, doc.status, { note: body.note });
  await doc.save();
  if (refund?.settled) await settleRefund(refund.doc);
  await issueInvoiceOnConfirm(doc);
  await notifyOrderStatus(doc, { previousStatus: before.status });
  if (doc.status === "confirmed") await autoShip(doc, "confirmed");
  if (doc.status === "cancelled") await cancelShipment(doc);
  await writeAudit({
    req,
    action: "order.status_update",
    resource: "order",
    resourceId: doc._id,
    before: { status: before.status },
    after: { status: doc.status, awb: doc.awb, courier: doc.courier, expectedDeliveryAt: doc.expectedDeliveryAt },
  });
  return getById(doc._id);
};

export const updateInternalNote = async (id, { internalNote }, req) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  doc.internalNote = internalNote;
  await doc.save();
  await writeAudit({
    req,
    action: "order.internal_note",
    resource: "order",
    resourceId: doc._id,
    after: { internalNote },
  });
  // The full detail (refunds, return request, timeline), same as GET /:id, so
  // the order page doesn't lose those sections after saving a note.
  return getById(doc._id);
};

export const cancel = async (id, { reason, refund }, req) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  if (doc.status === "delivered") {
    throw ApiError.badRequest("INVALID_STATE", "Delivered orders cannot be cancelled");
  }
  if (doc.status === "cancelled") {
    throw ApiError.badRequest("INVALID_STATE", "Order is already cancelled");
  }
  await assertStatusEditable(doc, "cancelled");
  const previousStatus = doc.status;
  // A paid online order is always refunded in full: keeping the money for a
  // cancelled order is never the intent. `refund` stays in the body for older panels.
  const refundResult = await cancelEffects(doc, reason);
  doc.status = "cancelled";
  doc.cancelReason = reason;
  advanceTimeline(doc, "cancelled", { note: reason });
  await doc.save();
  if (refundResult?.settled) await settleRefund(refundResult.doc);
  await notifyOrderStatus(doc, { previousStatus });
  await cancelShipment(doc);
  await writeAudit({
    req,
    action: "order.cancel",
    resource: "order",
    resourceId: doc._id,
    meta: { reason, refundRequested: Boolean(refund), refundId: refundResult?.doc?._id ?? null },
  });
  return {
    order: await getById(doc._id),
    refund: refundResult ? { id: refundResult.doc._id, amount: refundResult.doc.amount, status: refundResult.doc.status } : null,
  };
};

export const bulkStatus = async ({ ids, status, note }, req) => {
  const dbStatus = ORDER_STATUS_TO_DB[status];
  const docs = await Order.find({ $or: [{ _id: { $in: ids } }, { orderNumber: { $in: ids } }] });
  let modified = 0;
  const errors = [];
  for (const doc of docs) {
    try {
      if (doc.status === "delivered" && status !== "Delivered") {
        errors.push({ id: doc.orderNumber ?? doc._id, message: "Delivered order cannot be reverted" });
        continue;
      }
      // eslint-disable-next-line no-await-in-loop
      await assertStatusEditable(doc, dbStatus);
      const previousStatus = doc.status;
      const refund =
        dbStatus === "cancelled" && previousStatus !== "cancelled"
          ? // eslint-disable-next-line no-await-in-loop
            await cancelEffects(doc, note || "Cancelled by store")
          : null;
      doc.status = dbStatus;
      advanceTimeline(doc, dbStatus, { note });
      // eslint-disable-next-line no-await-in-loop
      await doc.save();
      // eslint-disable-next-line no-await-in-loop
      if (refund?.settled) await settleRefund(refund.doc);
      // eslint-disable-next-line no-await-in-loop
      await issueInvoiceOnConfirm(doc);
      // eslint-disable-next-line no-await-in-loop
      await notifyOrderStatus(doc, { previousStatus });
      // eslint-disable-next-line no-await-in-loop
      if (dbStatus === "confirmed") await autoShip(doc, "confirmed");
      // eslint-disable-next-line no-await-in-loop
      if (dbStatus === "cancelled") await cancelShipment(doc);
      modified += 1;
    } catch (e) {
      errors.push({ id: doc.orderNumber ?? doc._id, message: e.message });
    }
  }
  await writeAudit({
    req,
    action: "order.bulk_status",
    resource: "order",
    meta: { ids, status, modified, errors: errors.length },
  });
  return { matched: docs.length, modified, errors };
};

export const exportCsv = async (q) => {
  const filter = buildFilter(q);
  const docs = await Order.find(filter).limit(10000).lean();
  const headers = [
    "OrderID",
    "OrderType",
    "Customer",
    "Phone",
    "City",
    "Status",
    "PaymentMethod",
    "Total",
    "Date",
  ];
  const lines = [headers.join(",")];
  for (const o of docs) {
    lines.push(
      [
        o.orderNumber ?? o._id,
        o.orderType ?? "regular",
        JSON.stringify(o.address?.name ?? ""),
        o.address?.phone ?? "",
        JSON.stringify(o.address?.city ?? ""),
        ORDER_STATUS_FROM_DB[o.status] ?? "",
        adminPaymentMethod(o.payment),
        o.total,
        new Date(o.placedAt ?? o.createdAt).toISOString(),
      ].join(","),
    );
  }
  return { content: lines.join("\n"), filename: `orders-${Date.now()}.csv` };
};

// ---------------------------------------------------------------------------
// Invoice
// ---------------------------------------------------------------------------

const loadInvoiceableOrder = async (id) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  const blocked = invoiceBlockReason(doc);
  if (blocked) {
    const hint = {
      NOT_CONFIRMED: " Confirm the order first.",
      PAYMENT_PENDING:
        doc.payment?.method === "cod"
          ? " Reconcile the collected cash under COD first."
          : " This order has not been paid.",
    }[blocked] ?? "";
    throw ApiError.conflict("INVOICE_NOT_AVAILABLE", `${invoiceBlockMessage(blocked, doc)}.${hint}`, { details: { reason: blocked } });
  }
  return doc;
};

export const invoicePdf = async (id) => getInvoicePdf(await loadInvoiceableOrder(id));

export const invoiceHtml = async (id) => {
  const doc = await loadInvoiceableOrder(id);
  await ensureInvoice(doc); // stamps the number the preview prints
  return buildInvoiceHtml(doc);
};

export const invoiceEmail = async (id, { to, message }, req) => {
  const doc = await loadInvoiceableOrder(id);
  let result;
  try {
    result = await emailInvoice(doc, { to, message });
  } catch (err) {
    if (err.code === "NO_RECIPIENT") throw ApiError.badRequest("NO_RECIPIENT", err.message, { field: "to" });
    throw err;
  }
  await writeAudit({
    req,
    action: "order.invoice_email",
    resource: "order",
    resourceId: doc._id,
    meta: { to: result.to, invoiceNumber: result.number },
  });
  return { sent: true, to: result.to, invoiceNumber: result.number };
};

// ---------------------------------------------------------------------------
// Shiprocket actions from the order page
// ---------------------------------------------------------------------------

/**
 * `create` books the shipment and assigns the courier/AWB; `pickup` schedules
 * the courier pickup; `label` returns the shipping label URL.
 */
export const shipmentAction = async (id, { action }, req) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  if (["cancelled", "delivered", "returned", "pending_payment"].includes(doc.status)) {
    throw ApiError.conflict("NOT_SHIPPABLE", `A ${doc.status.replace("_", " ")} order can't be shipped`);
  }
  if (doc.payment?.method === "online" && doc.payment?.status !== "paid") {
    throw ApiError.conflict("NOT_PAID", "This online order hasn't been paid yet");
  }
  let labelUrl = null;
  try {
    if (action === "create") {
      await shipOrder(doc, { force: false });
      if (!doc.awb) await shipOrder(doc, { force: true });
    } else if (action === "pickup") {
      if (!doc.awb) throw new Error("Assign a courier first (Create shipment)");
      await schedulePickup(doc.shipment.shipmentId);
      doc.shipment.pickupScheduledAt = new Date();
      doc.markModified("shipment");
      await doc.save();
    } else if (action === "label") {
      labelUrl = await labelFor(doc);
    }
  } catch (err) {
    if (err.code === "SHIPROCKET_NOT_CONFIGURED") throw ApiError.badRequest("SHIPROCKET_NOT_CONFIGURED", err.message);
    await setShipmentFields(doc._id, { error: err.message });
    throw ApiError.badGateway("SHIPROCKET_ERROR", err.message);
  }
  await writeAudit({ req, action: `order.shipment_${action}`, resource: "order", resourceId: doc._id, meta: { awb: doc.awb } });
  return { order: await getById(doc._id), labelUrl };
};
