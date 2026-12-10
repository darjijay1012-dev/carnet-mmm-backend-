import mongoose from "mongoose";
import Order from "../../order/order.model.js";
import Product from "../../product/product.model.js";
import Category from "../../category/category.model.js";
import { ORDER_STATUS_FROM_DB, PAYMENT_METHOD_FROM_DB } from "../admin.mappers.js";

const startOfToday = () => {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d;
};
const startOfYesterday = () => {
  const d = startOfToday();
  d.setDate(d.getDate() - 1);
  return d;
};
const istDay = (d) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });

const startOfNDaysAgo = (n) => {
  const d = startOfToday();
  d.setDate(d.getDate() - n);
  return d;
};

export const stats = async () => {
  const today = startOfToday();
  const yest = startOfYesterday();

  const [todayAgg, yestAgg, pending, lowStock] = await Promise.all([
    Order.aggregate([
      { $match: { placedAt: { $gte: today }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      { $group: { _id: null, count: { $sum: 1 }, revenue: { $sum: "$total" } } },
    ]),
    Order.aggregate([
      { $match: { placedAt: { $gte: yest, $lt: today }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      { $group: { _id: null, count: { $sum: 1 }, revenue: { $sum: "$total" } } },
    ]),
    Order.countDocuments({
      status: { $in: ["placed", "confirmed", "packed", "dispatched", "out_for_delivery"] },
      isTest: { $ne: true },
    }),
    // "Low Stock" = low but NOT zero (stock > 0). Truly-zero items are
    // "Out of Stock". This must match the inventory list's Low Stock filter
    // (inventory.service.js) so the dashboard count and the "View products →"
    // destination agree — otherwise the count shows N but the tab is empty.
    Product.countDocuments({
      isActive: true,
      isTest: { $ne: true },
      stock: { $gt: 0 },
      $expr: { $lte: ["$stock", { $ifNull: ["$lowStockThreshold", 5] }] },
    }),
  ]);

  const tCount = todayAgg[0]?.count ?? 0;
  const tRev = todayAgg[0]?.revenue ?? 0;
  const yCount = yestAgg[0]?.count ?? 0;
  const yRev = yestAgg[0]?.revenue ?? 0;
  const pct = (cur, prev) => (prev === 0 ? (cur > 0 ? "+100%" : "0%") : `${cur >= prev ? "+" : ""}${Math.round(((cur - prev) / prev) * 100)}%`);

  return {
    todayOrders: tCount,
    todayRevenue: tRev,
    pendingDeliveries: pending,
    lowStockAlerts: lowStock,
    trends: {
      orders: `${pct(tCount, yCount)} vs yesterday`,
      revenue: `${tRev - yRev >= 0 ? "+" : "-"}₹${Math.abs(tRev - yRev).toLocaleString("en-IN")} vs yesterday`,
      revenuePct: `${pct(tRev, yRev)} vs yesterday`,
      deliveries: pending > 0 ? "Needs attention" : "On track",
    },
  };
};

export const revenueChart = async (period = "7D") => {
  const days = period === "90D" ? 90 : period === "30D" ? 30 : 7;
  const since = startOfNDaysAgo(days - 1);
  const rows = await Order.aggregate([
    { $match: { placedAt: { $gte: since }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m-%d", date: "$placedAt", timezone: "Asia/Kolkata" } },
        revenue: { $sum: "$total" },
      },
    },
    { $sort: { _id: 1 } },
  ]);

  const map = new Map(rows.map((r) => [r._id, r.revenue]));
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(since);
    d.setDate(since.getDate() + i);
    // Buckets are grouped by the IST calendar day, so key by the IST day too
    // (toISOString() is the UTC day, which is a day early on an IST server).
    const key = istDay(d);
    out.push({
      date: d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" }),
      isoDate: key,
      revenue: map.get(key) ?? 0,
    });
  }
  return out;
};

const PALETTE = ["#E8A020", "#1C2951", "#2D9B4E", "#9298A8", "#D5436C", "#6F4E37"];

export const categoryOrders = async () => {
  const rows = await Order.aggregate([
    { $match: { status: { $ne: "cancelled" }, isTest: { $ne: true } } },
    { $unwind: "$items" },
    {
      $group: {
        _id: "$items.categoryId",
        value: { $sum: 1 },
        revenue: { $sum: "$items.lineTotal" },
      },
    },
    { $sort: { value: -1 } },
  ]);

  const categoryIds = rows.map((r) => r._id).filter(Boolean);
  const cats = categoryIds.length
    ? await Category.find({ _id: mongoose.trusted({ $in: categoryIds }) }).lean()
    : [];
  const nameById = new Map(cats.map((c) => [c._id, c.name]));

  let total = 0;
  const data = rows.map((r, i) => {
    total += r.value;
    return {
      name: nameById.get(r._id) ?? "Uncategorised",
      value: r.value,
      revenue: r.revenue,
      color: PALETTE[i % PALETTE.length],
    };
  });
  return { data, totalOrders: total };
};

const orderToCard = (o) => ({
  id: o.orderNumber ?? o._id,
  orderNumber: o.orderNumber ?? o._id,
  internalId: o._id,
  paymentStatus: o.payment?.status ?? null,
  customer: o.address?.name ?? "—",
  customerPhone: o.address?.phone ?? "",
  city: o.address?.city ?? "",
  total: o.total,
  paymentMethod: PAYMENT_METHOD_FROM_DB(o.payment?.method, o.payment?.gatewayMethod),
  status: ORDER_STATUS_FROM_DB[o.status] ?? "Placed",
  date: o.placedAt,
  itemCount: o.items?.length ?? 0,
});

export const recentOrders = async (limit = 8) => {
  const docs = await Order.find({ isTest: { $ne: true } })
    .sort({ placedAt: -1 })
    .limit(Math.min(Math.max(limit, 1), 50))
    .lean();
  return docs.map(orderToCard);
};

export const topProducts = async (limit = 6) => {
  const rows = await Order.aggregate([
    { $match: { status: { $ne: "cancelled" }, isTest: { $ne: true }, placedAt: { $gte: startOfNDaysAgo(7) } } },
    { $unwind: "$items" },
    {
      $group: {
        _id: "$items.productId",
        name: { $first: "$items.name" },
        thumbnail: { $first: "$items.thumbnail" },
        unitsSold: { $sum: "$items.qty" },
        revenue: { $sum: "$items.lineTotal" },
      },
    },
    { $sort: { revenue: -1 } },
    { $limit: Math.min(Math.max(limit, 1), 50) },
  ]);
  return rows.map((r, i) => ({
    rank: i + 1,
    productId: r._id,
    name: r.name,
    unitsSold: r.unitsSold,
    revenue: r.revenue,
    imageUrl: r.thumbnail ?? null,
  }));
};
