import Order from "../../order/order.model.js";
import User from "../../user/user.model.js";
import ApiError from "../../../utils/ApiError.js";
import logger from "../../../config/logger.js";
import { advanceTimeline } from "../../order/timeline.util.js";
import {
  ensureInvoice,
  getInvoicePdf,
  buildInvoiceHtml,
  emailInvoice,
  NO_INVOICE_STATUSES,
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

const adminPaymentMethod = (payment) => {
  if (!payment) return "UPI";
  if (payment.method === "cod") return "COD";
  // Future: read razorpay method (`upi`, `card`, `wallet`) when persisted.
  return "UPI";
};

const toOrder = (o) => ({
  id: o.orderNumber ?? o._id,
  internalId: o._id,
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
  invoiceAvailable: !NO_INVOICE_STATUSES.includes(o.status),
  invoiceNumber: o.invoice?.number ?? null,
});

const buildFilter = (q) => {
  const f = {};
  if (q.status && q.status !== "All") {
    f.status = ORDER_STATUS_TO_DB[q.status];
  }
  if (q.paymentMethod && q.paymentMethod !== "All") {
    f["payment.method"] = PAYMENT_METHOD_TO_DB(q.paymentMethod);
  }
  if (q.city) f["address.city"] = new RegExp(`^${q.city}$`, "i");
  if (q.dateFrom || q.dateTo) {
    f.placedAt = {};
    if (q.dateFrom) f.placedAt.$gte = new Date(q.dateFrom);
    if (q.dateTo) f.placedAt.$lte = new Date(q.dateTo);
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
  const rows = await Order.aggregate([{ $group: { _id: "$status", count: { $sum: 1 } } }]);
  const out = {
    All: 0,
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
  if (doc.status !== "confirmed" || doc.invoice?.generated) return;
  try {
    await ensureInvoice(doc);
  } catch (err) {
    logger.error(
      { err, orderId: doc._id },
      "invoice generation failed on confirm; will retry lazily on first download",
    );
  }
};

export const getById = async (id) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  const out = toOrder(doc.toObject());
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
  doc.status = ORDER_STATUS_TO_DB[body.status];
  if (body.awb) doc.awb = body.awb;
  if (body.courier) doc.courier = body.courier;
  if (body.agent) {
    doc.deliveryAgent = doc.deliveryAgent ?? {};
    doc.deliveryAgent.name = body.agent;
  }
  advanceTimeline(doc, doc.status, { note: body.note });
  await doc.save();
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
    after: { status: doc.status, awb: doc.awb, courier: doc.courier },
  });
  return toOrder(doc.toObject());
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
  return toOrder(doc.toObject());
};

export const cancel = async (id, { reason, refund }, req) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  if (doc.status === "delivered") {
    throw ApiError.badRequest("INVALID_STATE", "Delivered orders cannot be cancelled");
  }
  const previousStatus = doc.status;
  doc.status = "cancelled";
  doc.cancelReason = reason;
  advanceTimeline(doc, "cancelled", { note: reason });
  await doc.save();
  await notifyOrderStatus(doc, { previousStatus });
  await cancelShipment(doc);
  // Refund: caller wires Razorpay; the cancel endpoint just records intent.
  await writeAudit({
    req,
    action: "order.cancel",
    resource: "order",
    resourceId: doc._id,
    meta: { reason, refundRequested: Boolean(refund) },
  });
  return { order: toOrder(doc.toObject()), refundRequested: Boolean(refund) };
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
      const previousStatus = doc.status;
      doc.status = dbStatus;
      advanceTimeline(doc, dbStatus, { note });
      // eslint-disable-next-line no-await-in-loop
      await doc.save();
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
  if (NO_INVOICE_STATUSES.includes(doc.status)) {
    throw ApiError.conflict(
      "INVOICE_NOT_AVAILABLE",
      doc.status === "cancelled"
        ? "Cancelled orders have no invoice"
        : "The invoice is issued once the order is confirmed. Confirm the order first.",
    );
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
  const fresh = await findOrderByAnyId(id);
  return { order: toOrder(fresh.toObject()), labelUrl };
};
