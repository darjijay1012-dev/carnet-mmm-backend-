import Order, { Refund } from "../../order/order.model.js";
import { PAYMENT_METHOD_FROM_DB } from "../admin.mappers.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination, parseSort } from "../admin.response.js";
import { PAYMENT_METHOD_TO_DB, PAYMENT_STATUS_FROM_DB } from "../admin.mappers.js";
import { writeAudit } from "../models/auditLog.model.js";

const methodFromOrder = (o) =>
  PAYMENT_METHOD_FROM_DB(o.payment?.method, o.payment?.gatewayMethod);

const toPayment = (o) => ({
  id: o.payment?._id ?? `pmt_${o._id}`,
  orderId: o.orderNumber ?? o._id,
  orderNumber: o.orderNumber ?? o._id,
  orderRef: o._id,
  customer: o.address?.name ?? "—",
  amount: o.total,
  method: methodFromOrder(o),
  gatewayId: o.payment?.razorpayPaymentId ?? null,
  gatewayOrderId: o.payment?.razorpayOrderId ?? null,
  status: PAYMENT_STATUS_FROM_DB[o.payment?.status] ?? "Pending",
  date: o.payment?.paidAt ?? o.placedAt ?? o.createdAt,
});

// "UPI" → gatewayMethod "upi", "Pay Later" → "paylater".
const GATEWAY_METHOD_FILTER = {
  UPI: "upi",
  Card: "card",
  Netbanking: "netbanking",
  Wallet: "wallet",
  EMI: "emi",
  "Pay Later": "paylater",
};

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** "2026-03-01" is the whole day; a full timestamp is used as given. */
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const parseDate = (value, endOfDay) => {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw ApiError.badRequest("VALIDATION_ERROR", `"${value}" isn't a valid date`);
  }
  if (endOfDay && DATE_ONLY.test(value)) d.setUTCDate(d.getUTCDate() + 1);
  return d;
};

const buildFilter = (q) => {
  const f = {};
  if (q.method && q.method !== "All") {
    f["payment.method"] = PAYMENT_METHOD_TO_DB(q.method);
    const gateway = GATEWAY_METHOD_FILTER[q.method];
    // Stored as Razorpay reports it ("upi", "card", …); match regardless of case.
    if (gateway) f["payment.gatewayMethod"] = new RegExp(`^${gateway}$`, "i");
  }
  if (q.status && q.status !== "All") {
    const inverse = {
      Captured: ["paid", "authorized"],
      Pending: ["pending"],
      Failed: ["failed", "cancelled"],
      Refunded: ["refunded"],
    };
    f["payment.status"] = { $in: inverse[q.status] };
  }
  if (q.dateFrom || q.dateTo) {
    f.placedAt = {};
    const from = parseDate(q.dateFrom, false);
    const to = parseDate(q.dateTo, true);
    if (from) f.placedAt.$gte = from;
    if (to) f.placedAt[DATE_ONLY.test(q.dateTo) ? "$lt" : "$lte"] = to;
  }
  if (typeof q.search === "string" && q.search.trim()) {
    const r = new RegExp(escapeRegex(q.search.trim()), "i");
    f.$or = [
      { orderNumber: r },
      { "address.name": r },
      { "address.phone": r },
      { "payment.razorpayPaymentId": r },
      { "payment.razorpayOrderId": r },
    ];
  }
  return f;
};

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const sort = parseSort(q.sort, { date: "placedAt", amount: "total" }, { placedAt: -1 });
  const filter = buildFilter(q);
  const [docs, total] = await Promise.all([
    Order.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);
  return { data: docs.map(toPayment), meta: buildMeta(page, limit, total) };
};

export const summary = async ({ period = "30D" } = {}) => {
  const days = period === "90D" ? 90 : period === "7D" ? 7 : 30;
  const since = new Date();
  since.setDate(since.getDate() - days);

  const monthStart = new Date();
  monthStart.setDate(1);
  monthStart.setHours(0, 0, 0, 0);

  const lastMonthStart = new Date(monthStart);
  lastMonthStart.setMonth(lastMonthStart.getMonth() - 1);

  const [periodAgg, monthAgg, prevMonthAgg, codPending, refundsAgg] = await Promise.all([
    Order.aggregate([
      { $match: { placedAt: { $gte: since }, "payment.status": { $in: ["paid", "authorized"] }, isTest: { $ne: true } } },
      { $group: { _id: null, v: { $sum: "$total" } } },
    ]),
    Order.aggregate([
      { $match: { placedAt: { $gte: monthStart }, "payment.status": { $in: ["paid", "authorized"] }, isTest: { $ne: true } } },
      { $group: { _id: null, v: { $sum: "$total" } } },
    ]),
    Order.aggregate([
      {
        $match: {
          placedAt: { $gte: lastMonthStart, $lt: monthStart },
          "payment.status": { $in: ["paid", "authorized"] },
          isTest: { $ne: true },
        },
      },
      { $group: { _id: null, v: { $sum: "$total" } } },
    ]),
    Order.aggregate([
      {
        $match: {
          "payment.method": "cod",
          isTest: { $ne: true },
          status: { $nin: ["delivered", "cancelled"] },
        },
      },
      { $group: { _id: null, v: { $sum: "$total" } } },
    ]),
    Refund.aggregate([
      { $match: { createdAt: { $gte: monthStart }, status: "processed" } },
      { $group: { _id: null, v: { $sum: "$amount" } } },
    ]),
  ]);

  const month = monthAgg[0]?.v ?? 0;
  const prevMonth = prevMonthAgg[0]?.v ?? 0;
  const delta = month - prevMonth;
  const pctV = prevMonth ? Math.round(((month - prevMonth) / prevMonth) * 100) : 0;

  return {
    totalRevenue: periodAgg[0]?.v ?? 0,
    thisMonth: month,
    codPending: codPending[0]?.v ?? 0,
    refunds: refundsAgg[0]?.v ?? 0,
    trends: {
      revenue: `${pctV >= 0 ? "+" : ""}${pctV}%`,
      thisMonth: `${delta >= 0 ? "+" : "-"}₹${Math.abs(delta).toLocaleString("en-IN")} vs prev month`,
    },
  };
};

const PALETTE = {
  UPI: "#1C2951",
  Card: "#E8A020",
  COD: "#9298A8",
  Wallet: "#2D9B4E",
  Netbanking: "#2D4070",
  EMI: "#B07A1A",
  "Pay Later": "#6B7280",
  Online: "#4B5563",
};

export const methodBreakdown = async ({ period = "30D" } = {}) => {
  const days = period === "90D" ? 90 : period === "7D" ? 7 : 30;
  const since = new Date();
  since.setDate(since.getDate() - days);

  const rows = await Order.aggregate([
    { $match: { placedAt: { $gte: since }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
    // Group on the real instrument, not just online-vs-cod, so the mix shows
    // Card / UPI / Netbanking separately instead of calling everything UPI.
    {
      $group: {
        _id: { method: "$payment.method", gateway: "$payment.gatewayMethod" },
        count: { $sum: 1 },
        amount: { $sum: "$total" },
      },
    },
  ]);

  // Several groups can collapse onto one label (every online order with no
  // gatewayMethod recorded becomes "Online"), so merge before computing shares.
  const byLabel = new Map();
  let total = 0;
  for (const r of rows) {
    const name = PAYMENT_METHOD_FROM_DB(r._id?.method, r._id?.gateway);
    const prev = byLabel.get(name) ?? { count: 0, amount: 0 };
    byLabel.set(name, { count: prev.count + r.count, amount: prev.amount + r.amount });
    total += r.count;
  }

  return [...byLabel.entries()].map(([name, v]) => ({
    name,
    value: total ? Math.round((v.count / total) * 100) : 0,
    amount: v.amount,
    color: PALETTE[name] ?? "#9298A8",
  }));
};

export const refund = async (id, body, req) => {
  // `id` may be payment id (`pmt_*`) or order id. Look up the order either way.
  const order = await Order.findOne({
    $or: [{ "payment._id": id }, { _id: id }, { orderNumber: id }],
  });
  if (!order) throw ApiError.notFound("NOT_FOUND", "Payment not found");

  if (body.idempotencyKey) {
    const existing = await Refund.findOne({ providerRefundId: body.idempotencyKey });
    if (existing) return existing.toObject();
  }

  const refundDoc = await Refund.create({
    paymentId: order.payment?._id ?? `pmt_${order._id}`,
    orderId: order._id,
    amount: body.amount,
    status: order.payment?.method === "online" ? "pending" : "processed",
    providerRefundId: body.idempotencyKey ?? null,
    expectedBy: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
  });

  if (body.amount >= order.total) {
    order.payment.status = "refunded";
    order.payment.refundedAt = new Date();
    await order.save();
  }

  await writeAudit({
    req,
    action: "payment.refund",
    resource: "order",
    resourceId: order._id,
    meta: { amount: body.amount, reason: body.reason },
  });

  return {
    id: refundDoc._id,
    orderId: order.orderNumber ?? order._id,
    amount: refundDoc.amount,
    status: refundDoc.status,
    expectedBy: refundDoc.expectedBy,
  };
};

export const exportCsv = async (q) => {
  const filter = buildFilter(q);
  const docs = await Order.find(filter).sort({ placedAt: -1 }).limit(10000).lean();
  const headers = ["paymentId", "orderId", "customer", "amount", "method", "status", "gatewayId", "date"];
  const lines = [headers.join(",")];
  for (const o of docs) {
    const p = toPayment(o);
    lines.push(
      [
        p.id,
        p.orderId,
        JSON.stringify(p.customer),
        p.amount,
        p.method,
        p.status,
        p.gatewayId ?? "",
        p.date ? new Date(p.date).toISOString() : "",
      ].join(","),
    );
  }
  return { content: lines.join("\n"), filename: `payments-${Date.now()}.csv` };
};
