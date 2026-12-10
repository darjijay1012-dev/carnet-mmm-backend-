import Order from "../../order/order.model.js";
import User from "../../user/user.model.js";
import Category from "../../category/category.model.js";

const DAY_MS = 24 * 60 * 60 * 1000;
const PRESET_DAYS = { "7d": 7, "30d": 30, "90d": 90, "7D": 7, "30D": 30, "90D": 90 };
const MAX_DAYS = 366 * 2;

/** The IST calendar day of an instant, "YYYY-MM-DD" — how the aggregations bucket. */
const istDay = (d) => d.toLocaleDateString("en-CA", { timeZone: "Asia/Kolkata" });
const shortLabel = (d) =>
  d.toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: "Asia/Kolkata" });

/**
 * The window a request asks for, plus the equally long window just before it
 * (for "vs previous period"). Accepts what the admin sends —
 * `{ range: "7d"|"30d"|"90d"|"ytd"|"custom", from, to }` — and the older
 * `{ period: "7D"|"30D"|"90D" }`. Every analytics endpoint reads it, so the
 * charts follow the date range picked on the page instead of a fixed 30 days.
 */
export const resolveWindow = (q = {}, fallbackDays = 30) => {
  const { range, from, to, period } = q;
  let start;
  let end;
  if (from && to && !Number.isNaN(Date.parse(from)) && !Number.isNaN(Date.parse(to))) {
    start = new Date(from);
    start.setHours(0, 0, 0, 0);
    end = new Date(to);
    end.setHours(23, 59, 59, 999);
    if (end < start) {
      // Picked backwards: use the same two days the other way round.
      start = new Date(to);
      start.setHours(0, 0, 0, 0);
      end = new Date(from);
      end.setHours(23, 59, 59, 999);
    }
  } else {
    end = new Date();
    end.setHours(23, 59, 59, 999);
    start = new Date(end);
    if (range === "ytd") {
      start = new Date(end.getFullYear(), 0, 1);
    } else {
      const days = PRESET_DAYS[range] ?? PRESET_DAYS[period] ?? fallbackDays;
      start.setDate(start.getDate() - days + 1);
    }
    start.setHours(0, 0, 0, 0);
  }
  let days = Math.max(1, Math.round((end.getTime() + 1 - start.getTime()) / DAY_MS));
  if (days > MAX_DAYS) {
    start = new Date(end.getTime() + 1 - MAX_DAYS * DAY_MS);
    start.setHours(0, 0, 0, 0);
    days = MAX_DAYS;
  }
  const prevEnd = new Date(start.getTime() - 1);
  const prevStart = new Date(start.getTime() - days * DAY_MS);
  return { start, end, prevStart, prevEnd, days };
};

const wantsCompare = (compare) => compare === undefined || compare === true || compare === "true";

/** Signed whole-number percentage change, as a number. */
const pctNumber = (cur, prev) => {
  if (!prev) return cur > 0 ? 100 : 0;
  return Math.round(((cur - prev) / prev) * 1000) / 10;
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

export const kpis = async (q = {}) => {
  const { start, end, prevStart, prevEnd } = resolveWindow(q);
  const compare = wantsCompare(q.compare);
  const [cur, prev, returningRows, newCustomers, prevNewCustomers] = await Promise.all([
    aggregateWindow(start, end),
    compare ? aggregateWindow(prevStart, prevEnd) : Promise.resolve({ revenue: 0, orders: 0, aov: 0 }),
    Order.aggregate([
      { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      { $group: { _id: "$userId", c: { $sum: 1 } } },
      { $group: { _id: null, total: { $sum: 1 }, repeat: { $sum: { $cond: [{ $gt: ["$c", 1] }, 1, 0] } } } },
    ]),
    User.countDocuments({ createdAt: { $gte: start, $lte: end } }),
    compare ? User.countDocuments({ createdAt: { $gte: prevStart, $lte: prevEnd } }) : Promise.resolve(0),
  ]);
  const rr = returningRows[0];
  const returning = rr?.total ? Math.round((rr.repeat / rr.total) * 100) : 0;
  return {
    totalRevenue: cur.revenue,
    totalOrders: cur.orders,
    avgOrderValue: cur.aov,
    returningCustomers: returning,
    // Names the admin's Analytics page reads.
    ordersCount: cur.orders,
    averageOrderValue: cur.aov,
    customersAcquired: newCustomers,
    activeCustomers: cur.uniqueUsers,
    ...(compare
      ? {
          revenueDelta: pctNumber(cur.revenue, prev.revenue),
          ordersDelta: pctNumber(cur.orders, prev.orders),
          aovDelta: pctNumber(cur.aov, prev.aov),
          customersDelta: pctNumber(newCustomers, prevNewCustomers),
        }
      : {}),
    trends:
      compare
        ? {
            revenue: pct(cur.revenue, prev.revenue),
            orders: pct(cur.orders, prev.orders),
            aov: pct(cur.aov, prev.aov),
            returning: `${returning}%`,
          }
        : undefined,
  };
};

export const dailyRevenue = async (q = {}) => {
  const { start, end, prevStart, prevEnd, days } = resolveWindow(q, 7);
  const compare = q.compare === true || q.compare === "true";
  const grp = (from, to) =>
    Order.aggregate([
      { $match: { placedAt: { $gte: from, $lte: to }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
      {
        $group: {
          _id: { $dateToString: { format: "%Y-%m-%d", date: "$placedAt", timezone: "Asia/Kolkata" } },
          v: { $sum: "$total" },
          n: { $sum: 1 },
        },
      },
    ]);
  const [curRows, prevRows] = await Promise.all([grp(start, end), compare ? grp(prevStart, prevEnd) : Promise.resolve([])]);
  const cur = new Map(curRows.map((r) => [r._id, r]));
  const prev = new Map(prevRows.map((r) => [r._id, r.v]));

  const out = [];
  for (let i = 0; i < days; i += 1) {
    const d = new Date(start.getTime() + i * DAY_MS + DAY_MS / 2);
    const key = istDay(d);
    const prevKey = istDay(new Date(prevStart.getTime() + i * DAY_MS + DAY_MS / 2));
    const row = cur.get(key);
    const previous = compare ? (prev.get(prevKey) ?? 0) : undefined;
    out.push({
      date: shortLabel(d),
      isoDate: key,
      current: row?.v ?? 0,
      previous,
      revenue: row?.v ?? 0,
      orders: row?.n ?? 0,
      previousRevenue: previous,
    });
  }
  return out;
};

export const categoryRevenue = async (q = {}) => {
  const { start, end } = resolveWindow(q);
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

export const topProducts = async (q = {}) => {
  const { limit = 10 } = q;
  const { start, end, prevStart, prevEnd } = resolveWindow(q);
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

export const prepaidVsCod = async (q = {}) => {
  // A custom range shows the months it spans; otherwise the last `months` (6).
  let n;
  let start;
  let end;
  if (q.from && q.to && !Number.isNaN(Date.parse(q.from)) && !Number.isNaN(Date.parse(q.to))) {
    const w = resolveWindow(q);
    end = w.end;
    start = new Date(w.start.getFullYear(), w.start.getMonth(), 1);
    n = Math.min(24, (end.getFullYear() - start.getFullYear()) * 12 + end.getMonth() - start.getMonth() + 1);
  } else {
    n = Math.min(24, Math.max(1, Number(q.months) || 6));
    const now = new Date();
    start = new Date(now.getFullYear(), now.getMonth() - (n - 1), 1);
    end = now;
  }
  const rows = await Order.aggregate([
    { $match: { placedAt: { $gte: start, $lte: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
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

export const customerAcquisition = async (q = {}) => {
  const { start, end, days } = resolveWindow(q);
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
    const d = new Date(start.getTime() + i * DAY_MS + DAY_MS / 2);
    out.push({
      date: shortLabel(d),
      newCustomers: map.get(istDay(d)) ?? 0,
      // Per-day returning-customer counts aren't tracked here; the dedicated
      // new-vs-returning endpoint computes that. Keep the field for contract parity.
      returningCustomers: 0,
    });
  }
  return out;
};

export const newVsReturning = async (q = {}) => {
  const { start, end } = resolveWindow(q);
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
    { name: "Returning", value: total ? Math.round((returningC / total) * 100) : 0, revenue: returningR, count: returningC },
    { name: "New", value: total ? Math.round((newC / total) * 100) : 0, revenue: newR, count: newC },
  ];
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
  const { start, end } = resolveWindow(query);
  const label =
    query.from && query.to ? `${query.from}_to_${query.to}` : query.range ?? query.period ?? "30d";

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

  const fmtDate = (d) => istDay(d);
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

export const exportPdf = async ({ period = "30D", ...rest } = {}) => {
  // Real PDF generation deferred — return a stub CSV-style buffer the frontend
  // can treat as a downloadable artefact while the proper PDF renderer ships.
  const k = await kpis({ ...rest, period, compare: "true" });
  const body = JSON.stringify({ period, kpis: k }, null, 2);
  return { content: body, filename: `analytics-${period}-${Date.now()}.pdf.txt`, mime: "text/plain" };
};
