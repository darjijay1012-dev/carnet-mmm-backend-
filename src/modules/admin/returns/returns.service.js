import { Return, Refund } from "../../order/order.model.js";
import Order from "../../order/order.model.js";
import User from "../../user/user.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { RETURN_STATUS_FROM_DB } from "../admin.mappers.js";
import { writeAudit } from "../models/auditLog.model.js";

const STATUS_TO_DB = {
  Pending: "requested",
  Approved: "approved",
  Rejected: "rejected",
  "Refund Initiated": "received",
  Completed: "refunded",
};

const toAdmin = async (r) => {
  const [user, order] = await Promise.all([
    User.findById(r.userId).lean(),
    Order.findById(r.orderId).lean(),
  ]);
  const items = (r.items ?? []).map((it) => {
    const orderItem = order?.items?.find((o) => o._id === it.orderItemId);
    return {
      productId: orderItem?.productId,
      name: orderItem?.name ?? "—",
      qty: it.qty,
      reason: r.reason,
    };
  });
  const totalRefundAmount = items.reduce(
    (acc, it) =>
      acc +
      (order?.items?.find((o) => o.productId === it.productId)?.unitPrice ?? 0) * (it.qty ?? 0),
    0,
  );
  return {
    id: r._id,
    orderId: order?.orderNumber ?? r.orderId,
    customer: user?.name ?? "—",
    customerPhone: user?.phone ?? "",
    items,
    totalRefundAmount,
    reason: r.reason,
    status: RETURN_STATUS_FROM_DB[r.status] ?? "Pending",
    requestedAt: r.createdAt,
    resolvedAt: r.status === "refunded" || r.status === "rejected" ? r.updatedAt : null,
    imagesUrls: r.photos ?? [],
  };
};

const hydrate = (docs) => Promise.all(docs.map(toAdmin));

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const filter = {};
  if (q.status && q.status !== "All") filter.status = STATUS_TO_DB[q.status];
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

export const approve = async (id, body, req) => {
  const r = await Return.findById(id);
  if (!r) throw ApiError.notFound("NOT_FOUND", "Return not found");
  r.status = "approved";
  await r.save();
  await writeAudit({ req, action: "return.approve", resource: "return", resourceId: id, after: body });
  return toAdmin(r.toObject());
};

export const reject = async (id, { reason }, req) => {
  const r = await Return.findById(id);
  if (!r) throw ApiError.notFound("NOT_FOUND", "Return not found");
  r.status = "rejected";
  r.notes = reason;
  await r.save();
  await writeAudit({ req, action: "return.reject", resource: "return", resourceId: id, meta: { reason } });
  return toAdmin(r.toObject());
};

export const refund = async (id, body, req) => {
  const r = await Return.findById(id);
  if (!r) throw ApiError.notFound("NOT_FOUND", "Return not found");
  if (body.idempotencyKey) {
    const prior = await Refund.findOne({ providerRefundId: body.idempotencyKey });
    if (prior) return { ...prior.toObject(), id: prior._id };
  }
  const refundDoc = await Refund.create({
    paymentId: `pmt_${r.orderId}`,
    orderId: r.orderId,
    amount: body.amount,
    status: body.method === "manual" || body.method === "wallet" ? "processed" : "pending",
    providerRefundId: body.idempotencyKey ?? null,
    expectedBy: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });
  r.status = "received"; // Refund Initiated
  await r.save();
  await writeAudit({ req, action: "return.refund", resource: "return", resourceId: id, meta: body });
  return { id: refundDoc._id, returnId: r._id, amount: refundDoc.amount, status: refundDoc.status };
};

export const complete = async (id, req) => {
  const r = await Return.findById(id);
  if (!r) throw ApiError.notFound("NOT_FOUND", "Return not found");
  r.status = "refunded";
  await r.save();
  await Refund.updateMany({ orderId: r.orderId, status: "pending" }, { $set: { status: "processed" } });
  await writeAudit({ req, action: "return.complete", resource: "return", resourceId: id });
  return toAdmin(r.toObject());
};
