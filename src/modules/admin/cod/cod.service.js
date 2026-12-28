import mongoose from "mongoose";

import Order from "../../order/order.model.js";
import CodCollection, { CodReconciliation } from "../models/codCollection.model.js";
import ApiError from "../../../utils/ApiError.js";
import { DAY_MS, startOfShopDay, startOfShopMonth } from "../../../utils/shopDay.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";

// Auto-sync: every COD order in `orders` should have a matching `cod_collections` row.
const ensureCollection = async (order) => {
  if (order.payment?.method !== "cod") return null;
  const existing = await CodCollection.findOne({ orderId: order._id });
  if (existing) return existing;
  // Delivered is not the same as paid: the cash is in only once someone says so
  // (`confirm`), and that is also what lets the invoice be made.
  const paid = order.payment?.status === "paid";
  const row = {
    orderId: order._id,
    customerId: order.userId,
    customer: order.address?.name ?? "—",
    address: [order.address?.line1, order.address?.city].filter(Boolean).join(", "),
    amount: order.total,
    agentId: order.deliveryAgent?.id ?? null,
    agentName: order.deliveryAgent?.name ?? null,
    zone: order.zone ?? null,
    collectionStatus: paid ? "Collected" : "Pending",
    collected: paid ? order.total : null,
    date: order.placedAt,
  };
  try {
    return await CodCollection.create(row);
  } catch (err) {
    // The page asks for the list and the totals at the same moment, so both can
    // find a new cash order missing. The other request has just added it.
    if (err?.code !== 11000) throw err;
    return CodCollection.findOne({ orderId: order._id });
  }
};

const toRow = (c, orderNumber) => ({
  id: c.orderId,
  orderId: c.orderId,
  orderNumber: orderNumber ?? c.orderId,
  customer: c.customer,
  address: c.address,
  amount: c.amount,
  agent: c.agentName ?? "Unassigned",
  collectionStatus: c.collectionStatus,
  collected: c.collected,
  collectedAt: c.confirmedAt ?? null,
  date: c.date,
});

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// cod_collections stores the order's _id; the admin shows the order number.
const withOrderNumbers = async (docs) => {
  const ids = [...new Set(docs.map((d) => d.orderId))];
  if (!ids.length) return [];
  const orders = await Order.find({ _id: { $in: ids } }, { orderNumber: 1 }).lean();
  const numbers = new Map(orders.map((o) => [String(o._id), o.orderNumber]));
  return docs.map((d) => toRow(d, numbers.get(String(d.orderId))));
};

const orderNumberOf = async (orderId) =>
  (await Order.findById(orderId, { orderNumber: 1 }).lean())?.orderNumber;

const ensureCovered = async (filter) => {
  // Hydrate any missing rows from new COD orders that haven't been registered yet.
  const recentCod = await Order.find({ "payment.method": "cod" }).sort({ placedAt: -1 }).limit(500).lean();
  await Promise.all(recentCod.map((o) => ensureCollection(o)));
  return filter;
};

/** No cash will ever come for these, so they are not waiting to be collected. */
const cancelledIds = () => Order.distinct("_id", { "payment.method": "cod", status: "cancelled" });

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  await ensureCovered();
  const filter = { orderId: mongoose.trusted({ $nin: await cancelledIds() }) };
  if (q.agent) filter.agentId = q.agent;
  if (q.zone) filter.zone = q.zone;
  if (q.status && q.status !== "All") filter.collectionStatus = q.status;
  if (q.search?.trim()) {
    const r = new RegExp(escapeRegex(q.search.trim()), "i");
    const orders = await Order.find({ "payment.method": "cod", orderNumber: r }).select("_id").limit(500).lean();
    filter.$or = [
      { customer: r },
      { address: r },
      { orderId: mongoose.trusted({ $in: orders.map((o) => o._id) }) },
    ];
  }
  if (q.date) {
    // The same day as the totals above the list.
    const start = startOfShopDay(0, new Date(q.date));
    filter.date = { $gte: start, $lt: new Date(start.getTime() + DAY_MS) };
  }
  const [docs, total] = await Promise.all([
    CodCollection.find(filter).sort({ date: -1 }).skip(skip).limit(limit).lean(),
    CodCollection.countDocuments(filter),
  ]);
  return { data: await withOrderNumbers(docs), meta: buildMeta(page, limit, total) };
};

export const summary = async ({ date } = {}) => {
  await ensureCovered();
  const day = startOfShopDay(0, date ? new Date(date) : new Date());
  const dayEnd = new Date(day.getTime() + DAY_MS);
  const monthStart = startOfShopMonth(day);

  const live = { orderId: { $nin: await cancelledIds() } };
  const [today, pending, thisMonth] = await Promise.all([
    CodCollection.aggregate([
      { $match: { ...live, date: { $gte: day, $lt: dayEnd } } },
      {
        $group: {
          _id: null,
          orders: { $sum: 1 },
          collected: { $sum: { $cond: [{ $eq: ["$collectionStatus", "Collected"] }, "$collected", 0] } },
        },
      },
    ]),
    CodCollection.aggregate([
      { $match: { ...live, collectionStatus: "Pending" } },
      { $group: { _id: null, v: { $sum: "$amount" } } },
    ]),
    CodCollection.aggregate([
      {
        $match: {
          collectionStatus: "Collected",
          // Marked paid some other way: no moment of confirming, so its own day counts.
          $or: [{ confirmedAt: { $gte: monthStart } }, { confirmedAt: null, date: { $gte: monthStart } }],
        },
      },
      { $group: { _id: null, v: { $sum: "$collected" } } },
    ]),
  ]);

  const t = today[0] ?? { orders: 0, collected: 0 };
  const conversionRate = t.orders ? Math.round((t.collected / (t.orders * 1)) * 0) : 0;
  // conversion rate (% of orders successfully collected)
  const collectedCount = await CodCollection.countDocuments({
    date: { $gte: day, $lt: dayEnd },
    collectionStatus: "Collected",
  });
  return {
    codOrdersToday: t.orders,
    cashCollectedToday: t.collected,
    pendingCollection: pending[0]?.v ?? 0,
    conversionRate: t.orders ? Math.round((collectedCount / t.orders) * 100) : 0,
    thisMonth: thisMonth[0]?.v ?? 0,
    _trendsReserved: conversionRate,
  };
};

export const confirm = async (orderId, body, req) => {
  let doc = await CodCollection.findOne({ orderId });
  if (!doc) {
    // Confirmed from the order itself, before anyone opened the cash page.
    const order = await Order.findOne({ _id: orderId, "payment.method": "cod" }).lean();
    if (order) doc = await ensureCollection(order);
  }
  if (!doc) throw ApiError.notFound("NOT_FOUND", "COD record not found");
  doc.collectionStatus = "Collected";
  doc.collected = body.amount;
  doc.confirmedBy = body.confirmedBy ?? req?.admin?.id ?? null;
  doc.confirmedAt = new Date();
  if (body.note) doc.failureReason = null;
  await doc.save();

  await Order.updateOne({ _id: orderId }, { $set: { "payment.status": "paid", "payment.paidAt": new Date() } });

  await writeAudit({
    req,
    action: "cod.confirm",
    resource: "cod",
    resourceId: doc._id,
    after: { amount: body.amount },
  });
  return toRow(doc.toObject(), await orderNumberOf(orderId));
};

export const retry = async (orderId, req) => {
  const doc = await CodCollection.findOne({ orderId });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "COD record not found");
  if (doc.collectionStatus !== "Failed") {
    throw ApiError.badRequest("INVALID_STATE", "Only failed collections can be retried");
  }
  doc.collectionStatus = "Pending";
  doc.retryCount += 1;
  doc.failureReason = null;
  await doc.save();
  await writeAudit({ req, action: "cod.retry", resource: "cod", resourceId: doc._id });
  return toRow(doc.toObject(), await orderNumberOf(orderId));
};

export const reconcile = async (body, req) => {
  if (body.idempotencyKey) {
    const prior = await CodReconciliation.findOne({ idempotencyKey: body.idempotencyKey });
    if (prior) return { matched: prior.matched, variance: prior.variance, id: prior._id };
  }
  const day = startOfShopDay(0, new Date(body.date));
  const next = new Date(day.getTime() + DAY_MS);
  const agg = await CodCollection.aggregate([
    {
      $match: {
        agentId: body.agentId,
        confirmedAt: { $gte: day, $lt: next },
        collectionStatus: "Collected",
      },
    },
    { $group: { _id: null, v: { $sum: "$collected" } } },
  ]);
  const expected = agg[0]?.v ?? 0;
  const variance = body.physicalAmount - expected;
  const matched = variance === 0;

  const rec = await CodReconciliation.create({
    date: day,
    agentId: body.agentId,
    physicalAmount: body.physicalAmount,
    expectedAmount: expected,
    variance,
    matched,
    idempotencyKey: body.idempotencyKey ?? null,
    reconciledBy: req?.admin?.id ?? null,
  });
  await writeAudit({
    req,
    action: "cod.reconcile",
    resource: "cod",
    resourceId: rec._id,
    meta: { agentId: body.agentId, expected, physicalAmount: body.physicalAmount, variance },
  });
  return { matched, variance, expectedAmount: expected, id: rec._id };
};

export const exportCsv = async (q = {}) => {
  await ensureCovered();
  const filter = {};
  if (q.agent) filter.agentId = q.agent;
  if (q.zone) filter.zone = q.zone;
  if (q.status && q.status !== "All") filter.collectionStatus = q.status;
  const docs = await CodCollection.find(filter).limit(10000).lean();
  const headers = ["orderId", "customer", "amount", "agent", "status", "collected", "date"];
  const lines = [headers.join(",")];
  for (const d of docs) {
    lines.push(
      [
        d.orderId,
        JSON.stringify(d.customer),
        d.amount,
        JSON.stringify(d.agentName ?? ""),
        d.collectionStatus,
        d.collected ?? "",
        new Date(d.date).toISOString(),
      ].join(","),
    );
  }
  return { content: lines.join("\n"), filename: `cod-${Date.now()}.csv` };
};
