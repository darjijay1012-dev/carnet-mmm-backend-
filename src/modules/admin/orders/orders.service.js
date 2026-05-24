import Order from "../../order/order.model.js";
import ApiError from "../../../utils/ApiError.js";
import { writeAudit } from "../models/auditLog.model.js";
import { buildMeta, parsePagination, parseSort } from "../admin.response.js";
import {
  ORDER_STATUS_FROM_DB,
  ORDER_STATUS_TO_DB,
  PAYMENT_METHOD_FROM_DB,
  PAYMENT_METHOD_TO_DB,
} from "../admin.mappers.js";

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
  agent: o.deliveryAgent?.name ?? null,
  zone: o.zone ?? "—",
  timeline: (o.timeline ?? []).map((t) => ({
    action: t.label,
    timestamp: t.at,
    by: "System",
  })),
  internalNote: o.internalNote ?? null,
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

export const getById = async (id) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  return toOrder(doc.toObject());
};

export const updateStatus = async (id, body, req) => {
  const doc = await findOrderByAnyId(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  const before = doc.toObject();
  doc.status = ORDER_STATUS_TO_DB[body.status];
  if (body.awb) doc.awb = body.awb;
  if (body.agent) {
    doc.deliveryAgent = doc.deliveryAgent ?? {};
    doc.deliveryAgent.name = body.agent;
  }
  doc.timeline = doc.timeline ?? [];
  doc.timeline.push({
    label: body.note?.trim() ? `${body.status}: ${body.note}` : body.status,
    code: doc.status,
    at: new Date(),
    done: true,
    active: true,
    upcoming: false,
  });
  await doc.save();
  await writeAudit({
    req,
    action: "order.status_update",
    resource: "order",
    resourceId: doc._id,
    before: { status: before.status },
    after: { status: doc.status, awb: doc.awb },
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
  doc.status = "cancelled";
  doc.cancelReason = reason;
  doc.timeline = doc.timeline ?? [];
  doc.timeline.push({
    label: `Cancelled: ${reason}`,
    code: "cancelled",
    at: new Date(),
    done: true,
    active: true,
    upcoming: false,
  });
  await doc.save();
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
      doc.status = dbStatus;
      doc.timeline = doc.timeline ?? [];
      doc.timeline.push({
        label: note?.trim() ? `${status}: ${note}` : status,
        code: dbStatus,
        at: new Date(),
        done: true,
        active: true,
        upcoming: false,
      });
      // eslint-disable-next-line no-await-in-loop
      await doc.save();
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
