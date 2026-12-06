import Order from "../../order/order.model.js";
import User from "../../user/user.model.js";
import Category from "../../category/category.model.js";

const daysFromPeriod = (period) =>
  period === "90D" ? 90 : period === "7D" ? 7 : 30;

const periodWindow = (period) => {
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const days = daysFromPeriod(period);
  const start = new Date(end);
  start.setDate(start.getDate() - days + 1);
  start.setHours(0, 0, 0, 0);
  const prevStart = new Date(start);
  prevStart.setDate(prevStart.getDate() - days);
  const prevEnd = new Date(start);
  prevEnd.setMilliseconds(-1);
  return { start, end, prevStart, prevEnd, days };
};

const pct = (cur, prev) => {
  if (!prev) return cur > 0 ? "+100%" : "0%";
  const v = Math.round(((cur - prev) / prev) * 100);
  return `${v >= 0 ? "+" : ""}${v}%`;
};

const aggregateWindow = async (start, end) => {
  const rows = await Order.aggregate([
    { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
    {
      $group: {
        _id: null,
        revenue: { $sum: "$total" },
        orders: { $sum: 1 },
        uniqueUsers: { $addToSet: "$userId" },
      },
    },
  ]);
  const r = rows[0];
  return {
    revenue: r?.revenue ?? 0,
    orders: r?.orders ?? 0,
    aov: r?.orders ? Math.round(r.revenue / r.orders) : 0,
    uniqueUsers: r?.uniqueUsers?.length ?? 0,
  };
};

export const kpis = async ({ period = "30D", compare = "false" }) => {
  const { start, end, prevStart, prevEnd } = periodWindow(period);
  const [cur, prev, returningRows] = await Promise.all([
    aggregateWindow(start, end),
    compare === "true" ? aggregateWindow(prevStart, prevEnd) : Promise.resolve({ revenue: 0, orders: 0, aov: 0 }),
    Order.aggregate([
      { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      { $group: { _id: "$userId", c: { $sum: 1 } } },
      { $group: { _id: null, total: { $sum: 1 }, repeat: { $sum: { $cond: [{ $gt: ["$c", 1] }, 1, 0] } } } },
    ]),
  ]);
  const rr = returningRows[0];
  const returning = rr?.total ? Math.round((rr.repeat / rr.total) * 100) : 0;
  return {
    totalRevenue: cur.revenue,
    totalOrders: cur.orders,
    avgOrderValue: cur.aov,
    returningCustomers: returning,
    trends:
      compare === "true"
        ? {
            revenue: pct(cur.revenue, prev.revenue),
            orders: pct(cur.orders, prev.orders),
            aov: pct(cur.aov, prev.aov),
            returning: `${returning}%`,
          }
        : undefined,
  };
};

export const dailyRevenue = async ({ period = "7D", compare = "false" }) => {
  const { start, end, prevStart, prevEnd, days } = periodWindow(period);
  const grp = (from, to) =>
    Order.aggregate([
      { $match: { placedAt: { $gte: from, $lte: to }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$placedAt", timezone: "Asia/Kolkata" } },
          v: { $sum: "$total" },
        },
      },
    ]);
  const [curRows, prevRows] = await Promise.all([grp(start, end), compare === "true" ? grp(prevStart, prevEnd) : Promise.resolve([])]);
  const cur = new Map(curRows.map((r) => [r._id, r.v]));
  const prev = new Map(prevRows.map((r) => [r._id, r.v]));

  const out = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    const key = d.toISOString().slice(0, 10);
    const prevD = new Date(prevStart);
    prevD.setDate(prevStart.getDate() + i);
    const prevKey = prevD.toISOString().slice(0, 10);
    out.push({
      date: d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" }),
      current: cur.get(key) ?? 0,
      previous: compare === "true" ? (prev.get(prevKey) ?? 0) : undefined,
    });
  }
  return out;
};

export const categoryRevenue = async ({ period = "30D" }) => {
  const { start, end } = periodWindow(period);
  const rows = await Order.aggregate([
    { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
    { $unwind: "$items" },
    { $group: { _id: "$items.categoryId", revenue: { $sum: "$items.lineTotal" } } },
    { $sort: { revenue: -1 } },
  ]);
  const cats = await Category.find({ _id: { $in: rows.map((r) => r._id).filter(Boolean) } }).lean();
  const byId = new Map(cats.map((c) => [c._id, c.name]));
  return rows.map((r) => ({ name: byId.get(r._id) ?? "Uncategorised", revenue: r.revenue }));
};

export const topProducts = async ({ period = "30D", limit = 10 }) => {
  const { start, end, prevStart, prevEnd } = periodWindow(period);
  const grp = (from, to) =>
    Order.aggregate([
      { $match: { placedAt: { $gte: from, $lte: to }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.productId",
          name: { $first: "$items.name" },
          units: { $sum: "$items.qty" },
          revenue: { $sum: "$items.lineTotal" },
        },
      },
    ]);
  const [cur, prev] = await Promise.all([grp(start, end), grp(prevStart, prevEnd)]);
  const prevById = new Map(prev.map((r) => [r._id, r.revenue]));
  return cur
    .sort((a, b) => b.revenue - a.revenue)
    .slice(0, Number(limit) || 10)
    .map((r, i) => ({
      rank: i + 1,
      productId: r._id, // consumers key list rows by this (TopProductRow contract)
      name: r.name,
      unitsSold: r.units, // frontend reads `unitsSold`, not `units`
      revenue: r.revenue,
      growth: pct(r.revenue, prevById.get(r._id) ?? 0),
    }));
};

export const prepaidVsCod = async ({ months = 6 }) => {
  const n = Math.min(24, Math.max(1, Number(months) || 6));
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth() - (n - 1), 1);
  const rows = await Order.aggregate([
    { $match: { placedAt: { $gte: start }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
    {
      $group: {
        _id: {
          y: { $year: { date: "$placedAt", timezone: "Asia/Kolkata" } },
          m: { $month: { date: "$placedAt", timezone: "Asia/Kolkata" } },
          method: "$payment.method",
        },
        v: { $sum: "$total" },
      },
    },
  ]);

  const buckets = new Map();
  for (const r of rows) {
    const key = `${r._id.y}-${String(r._id.m).padStart(2, "0")}`;
    if (!buckets.has(key)) buckets.set(key, { month: key, prepaid: 0, cod: 0 });
    const b = buckets.get(key);
    if (r._id.method === "cod") b.cod += r.v;
    else b.prepaid += r.v;
  }
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const d = new Date(start.getFullYear(), start.getMonth() + i, 1);
    const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
    const b = buckets.get(key) ?? { month: key, prepaid: 0, cod: 0 };
    out.push({
      month: d.toLocaleString("en-IN", { month: "short" }),
      prepaid: b.prepaid,
      cod: b.cod,
    });
  }
  return out;
};

export const customerAcquisition = async ({ period = "30D" }) => {
  const { start, end, days } = periodWindow(period);
  const rows = await User.aggregate([
    { $match: { createdAt: { $gte: start, $lte: end } } },
    {
      $group: {
        _id: { $dateToString: { format: "%Y-%m-%d", date: "$createdAt", timezone: "Asia/Kolkata" } },
        n: { $sum: 1 },
      },
    },
  ]);
  const map = new Map(rows.map((r) => [r._id, r.n]));
  const out = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(start);
    d.setDate(start.getDate() + i);
    out.push({
      date: d.toLocaleDateString("en-IN", { day: "2-digit", month: "short" }),
      newCustomers: map.get(d.toISOString().slice(0, 10)) ?? 0,
      // Per-day returning-customer counts aren't tracked here; the dedicated
      // new-vs-returning endpoint computes that. Keep the field for contract parity.
      returningCustomers: 0,
    });
  }
  return out;
};

export const newVsReturning = async ({ period = "30D" }) => {
  const { start, end } = periodWindow(period);
  const rows = await Order.aggregate([
    { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
    { $group: { _id: "$userId", c: { $sum: 1 }, revenue: { $sum: "$total" } } },
  ]);
  const total = rows.length;
  let newC = 0;
  let returningC = 0;
  let newR = 0;
  let returningR = 0;
  for (const r of rows) {
    if (r.c === 1) {
      newC += 1;
      newR += r.revenue;
    } else {
      returningC += 1;
      returningR += r.revenue;
    }
  }
  return [
    { name: "Returning", value: total ? Math.round((returningC / total) * 100) : 0, revenue: returningR },
    { name: "New", value: total ? Math.round((newC / total) * 100) : 0, revenue: newR },
  ];
};

/**
 * Resolve an export window from whatever the client sends. The admin frontend
 * sends `{ range: "7d"|"30d"|"90d"|"custom", from, to }`; older callers send
 * `{ period: "7D"|"30D"|"90D" }`. We accept all of them so the exported file
 * always reflects the date range the user is actually looking at.
 */
const resolveExportWindow = ({ range, from, to, period } = {}) => {
  if (from && to) {
    const start = new Date(from);
    start.setHours(0, 0, 0, 0);
    const end = new Date(to);
    end.setHours(23, 59, 59, 999);
    return { start, end, label: `${from}_to_${to}`, days: null };
  }
  const daysMap = { "7d": 7, "30d": 30, "90d": 90, "7D": 7, "30D": 30, "90D": 90 };
  const days = daysMap[range] ?? daysMap[period] ?? 30;
  const end = new Date();
  end.setHours(23, 59, 59, 999);
  const start = new Date(end);
  start.setDate(start.getDate() - days + 1);
  start.setHours(0, 0, 0, 0);
  return { start, end, label: range ?? period ?? `${days}d`, days };
};

// RFC-4180 CSV cell: quote when it contains a comma, quote, or newline.
const csvCell = (value) => {
  const s = value === null || value === undefined ? "" : String(value);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const csvRow = (cells) => cells.map(csvCell).join(",");

/**
 * Analytics export. Returns a genuine CSV (UTF-8 with BOM so Excel opens it
 * cleanly with the ₹ symbol intact). Previously this returned CSV bytes but the
 * frontend saved them as `.xlsx`, which Excel rejected as "unsupported file
 * type" — the file now downloads as `.csv` and opens correctly everywhere.
 */
export const exportCsv = async (query = {}) => {
  const { start, end, label } = resolveExportWindow(query);

  const [summaryRows, dailyRows, topRows, catAggRows] = await Promise.all([
    Order.aggregate([
      { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      {
        $group: {
          _id: null,
          revenue: { $sum: "$total" },
          orders: { $sum: 1 },
          uniqueUsers: { $addToSet: "$userId" },
        },
      },
    ]),
    Order.aggregate([
      { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$placedAt", timezone: "Asia/Kolkata" } },
          revenue: { $sum: "$total" },
          orders: { $sum: 1 },
        },
      },
      { $sort: { _id: 1 } },
    ]),
    Order.aggregate([
      { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      { $unwind: "$items" },
      {
        $group: {
          _id: "$items.productId",
          name: { $first: "$items.name" },
          units: { $sum: "$items.qty" },
          revenue: { $sum: "$items.lineTotal" },
        },
      },
      { $sort: { revenue: -1 } },
      { $limit: 20 },
    ]),
    Order.aggregate([
      { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      { $unwind: "$items" },
      { $group: { _id: "$items.categoryId", revenue: { $sum: "$items.lineTotal" } } },
      { $sort: { revenue: -1 } },
    ]),
  ]);

  const cats = await Category.find({
    _id: { $in: catAggRows.map((r) => r._id).filter(Boolean) },
  }).lean();
  const catNameById = new Map(cats.map((c) => [c._id, c.name]));
  const catRows = catAggRows.map((r) => ({
    name: catNameById.get(r._id) ?? "Uncategorised",
    revenue: r.revenue,
  }));

  const s = summaryRows[0] ?? { revenue: 0, orders: 0, uniqueUsers: [] };
  const aov = s.orders ? Math.round(s.revenue / s.orders) : 0;

  const fmtDate = (d) => d.toISOString().slice(0, 10);
  const lines = [];
  lines.push(csvRow(["Carnet MMM — Analytics Export"]));
  lines.push(csvRow(["Range", label, "From", fmtDate(start), "To", fmtDate(end)]));
  lines.push("");
  lines.push(csvRow(["Summary"]));
  lines.push(csvRow(["Metric", "Value"]));
  lines.push(csvRow(["Total Revenue (INR)", s.revenue]));
  lines.push(csvRow(["Total Orders", s.orders]));
  lines.push(csvRow(["Average Order Value (INR)", aov]));
  lines.push(csvRow(["Unique Customers", s.uniqueUsers?.length ?? 0]));
  lines.push("");
  lines.push(csvRow(["Daily Revenue"]));
  lines.push(csvRow(["Date", "Revenue (INR)", "Orders"]));
  for (const d of dailyRows) lines.push(csvRow([d._id, d.revenue, d.orders]));
  lines.push("");
  lines.push(csvRow(["Revenue by Category"]));
  lines.push(csvRow(["Category", "Revenue (INR)"]));
  for (const c of catRows) lines.push(csvRow([c.name, c.revenue]));
  lines.push("");
  lines.push(csvRow(["Top Products"]));
  lines.push(csvRow(["Rank", "Product", "Units Sold", "Revenue (INR)"]));
  topRows.forEach((p, i) => lines.push(csvRow([i + 1, p.name, p.units, p.revenue])));

  // Prepend a UTF-8 BOM so Excel renders ₹ and other non-ASCII correctly.
  const content = `﻿${lines.join("\r\n")}`;
  return { content, filename: `carnet-analytics-${label}-${Date.now()}.csv` };
};

export const exportPdf = async ({ period = "30D" }) => {
  // Real PDF generation deferred — return a stub CSV-style buffer the frontend
  // can treat as a downloadable artefact while the proper PDF renderer ships.
  const k = await kpis({ period, compare: "true" });
  const body = JSON.stringify({ period, kpis: k }, null, 2);
  return { content: body, filename: `analytics-${period}-${Date.now()}.pdf.txt`, mime: "text/plain" };
};
