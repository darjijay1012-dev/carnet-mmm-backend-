import User from "../../user/user.model.js";
import Order from "../../order/order.model.js";
import Address from "../../address/address.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination, parseSort } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";
import { initials } from "../admin.mappers.js";

const baseCustomer = (u, stats = {}) => ({
  id: u._id,
  name: u.name ?? "—",
  avatarInitials: initials(u.name),
  phone: u.phone,
  email: u.email ?? null,
  city: u.city ?? null,
  totalOrders: stats.totalOrders ?? 0,
  totalSpent: stats.totalSpent ?? 0,
  joinDate: u.createdAt,
  lastOrderDate: stats.lastOrderDate ?? null,
  status: u.isBlocked ? "Blocked" : "Active",
});

const escapeRegex = (v) => String(v).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// Shared by the list and the CSV export, so an export matches what's on screen.
const buildFilter = (q = {}) => {
  const filter = {};
  // Escaped: a "(" in the city box used to throw an invalid-RegExp 500.
  if (q.city && q.city !== "All") filter.city = new RegExp(escapeRegex(q.city), "i");
  if (q.status && q.status !== "All") filter.isBlocked = q.status === "Blocked";
  if (q.search) {
    const r = new RegExp(escapeRegex(q.search), "i");
    filter.$or = [{ name: r }, { phone: r }, { email: r }, { city: r }];
  }
  return filter;
};

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const sort = parseSort(
    q.sort,
    { name: "name", joinDate: "createdAt", totalSpent: "totalSpent" },
    { createdAt: -1 },
  );
  const filter = buildFilter(q);

  const [users, total] = await Promise.all([
    User.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    User.countDocuments(filter),
  ]);

  const ids = users.map((u) => u._id);
  const orderStats = await Order.aggregate([
    { $match: { userId: { $in: ids }, status: { $ne: "cancelled" } } },
    {
      $group: {
        _id: "$userId",
        totalOrders: { $sum: 1 },
        totalSpent: { $sum: "$total" },
        lastOrderDate: { $max: "$placedAt" },
      },
    },
  ]);
  const statsById = new Map(orderStats.map((o) => [o._id, o]));
  return {
    data: users.map((u) => baseCustomer(u, statsById.get(u._id))),
    meta: buildMeta(page, limit, total),
  };
};

export const summary = async () => {
  const now = new Date();
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1);
  const lastMonthStart = new Date(now.getFullYear(), now.getMonth() - 1, 1);

  const [total, newThisMonth, newLastMonth, repeatRows] = await Promise.all([
    User.countDocuments({ isBlocked: false }),
    User.countDocuments({ createdAt: { $gte: monthStart } }),
    User.countDocuments({ createdAt: { $gte: lastMonthStart, $lt: monthStart } }),
    Order.aggregate([
      { $match: { status: { $ne: "cancelled" } } },
      { $group: { _id: "$userId", c: { $sum: 1 } } },
      { $group: { _id: null, total: { $sum: 1 }, repeat: { $sum: { $cond: [{ $gt: ["$c", 1] }, 1, 0] } } } },
    ]),
  ]);
  const r = repeatRows[0] ?? { total: 0, repeat: 0 };
  const returningRate = r.total ? Math.round((r.repeat / r.total) * 100) : 0;
  const newDelta = newThisMonth - newLastMonth;
  return {
    totalCustomers: total,
    newThisMonth,
    returningRate,
    trends: {
      total: `+${newThisMonth} this month`,
      new: `${newDelta >= 0 ? "+" : ""}${newDelta} vs prev month`,
      returning: `${returningRate}%`,
    },
  };
};

export const getById = async (id) => {
  const u = await User.findById(id).lean();
  if (!u) throw ApiError.notFound("NOT_FOUND", "Customer not found");
  const [orders, addresses, stats] = await Promise.all([
    Order.find({ userId: id }).sort({ placedAt: -1 }).limit(50).lean(),
    Address.find({ userId: id }).lean(),
    Order.aggregate([
      { $match: { userId: id, status: { $ne: "cancelled" } } },
      {
        $group: {
          _id: null,
          totalOrders: { $sum: 1 },
          totalSpent: { $sum: "$total" },
          lastOrderDate: { $max: "$placedAt" },
        },
      },
    ]),
  ]);
  return {
    ...baseCustomer(u, stats[0]),
    orders: orders.map((o) => ({
      id: o.orderNumber ?? o._id,
      total: o.total,
      status: o.status,
      date: o.placedAt,
    })),
    addresses: addresses.map((a) => ({
      id: a._id,
      ...a,
    })),
  };
};

export const updateStatus = async (id, { status, reason }, req) => {
  const u = await User.findById(id);
  if (!u) throw ApiError.notFound("NOT_FOUND", "Customer not found");
  u.isBlocked = status === "Blocked";
  await u.save();
  await writeAudit({
    req,
    action: "customer.status_update",
    resource: "user",
    resourceId: id,
    after: { status, reason },
  });
  return baseCustomer(u.toObject());
};

export const exportCsv = async (q = {}) => {
  const docs = await User.find(buildFilter(q)).limit(10000).lean();
  const headers = ["id", "name", "phone", "email", "city", "joinDate", "status"];
  const lines = [headers.join(",")];
  for (const u of docs) {
    lines.push(
      [
        u._id,
        JSON.stringify(u.name ?? ""),
        u.phone,
        u.email ?? "",
        JSON.stringify(u.city ?? ""),
        new Date(u.createdAt).toISOString(),
        u.isBlocked ? "Blocked" : "Active",
      ].join(","),
    );
  }
  return { content: lines.join("\n"), filename: `customers-${Date.now()}.csv` };
};
