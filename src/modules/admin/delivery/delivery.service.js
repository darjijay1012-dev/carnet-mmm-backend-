import Order from "../../order/order.model.js";
import AdminUser from "../models/adminUser.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { ORDER_STATUS_FROM_DB, ORDER_STATUS_TO_DB } from "../admin.mappers.js";
import { advanceTimeline } from "../../order/timeline.util.js";
import { notifyOrderStatus } from "../../order/orderNotify.js";
import { writeAudit } from "../models/auditLog.model.js";
import { courierLabel } from "../../../services/couriers.js";
import { syncTracking } from "../../order/shipping.service.js";

const toDelivery = (o) => ({
  id: o._id,
  orderId: o.orderNumber ?? o._id,
  customer: o.address?.name ?? "—",
  address: [o.address?.line1, o.address?.city].filter(Boolean).join(", "),
  zone: o.zone ?? "—",
  agent: o.deliveryAgent?.name ?? "Unassigned",
  awb: o.awb ?? null,
  courier: o.courier ?? null,
  courierLabel: courierLabel(o.courier),
  status: ORDER_STATUS_FROM_DB[o.status] ?? "Placed",
  eta: o.expectedDeliveryAt,
  lastUpdate: o.updatedAt,
});

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const filter = {
    status: { $in: ["packed", "dispatched", "out_for_delivery", "delivered"] },
  };
  if (q.status && q.status !== "All") filter.status = ORDER_STATUS_TO_DB[q.status];
  if (q.zone) filter.zone = q.zone;
  if (q.agent) filter["deliveryAgent.name"] = q.agent;
  if (q.date) {
    const start = new Date(q.date);
    start.setHours(0, 0, 0, 0);
    const end = new Date(start);
    end.setDate(end.getDate() + 1);
    filter.placedAt = { $gte: start, $lt: end };
  }
  if (q.search) {
    const r = new RegExp(q.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ orderNumber: r }, { awb: r }, { "address.name": r }];
  }
  const [docs, total] = await Promise.all([
    Order.find(filter).sort({ updatedAt: -1 }).skip(skip).limit(limit).lean(),
    Order.countDocuments(filter),
  ]);
  return { data: docs.map(toDelivery), meta: buildMeta(page, limit, total) };
};

export const agents = async () => {
  const agents = await AdminUser.find({ role: "Delivery Agent", active: true, deletedAt: null }).lean();
  const stats = await Order.aggregate([
    {
      $match: {
        status: { $in: ["packed", "dispatched", "out_for_delivery", "delivered"] },
        "deliveryAgent.name": { $ne: null },
      },
    },
    {
      $group: {
        _id: "$deliveryAgent.name",
        total: { $sum: 1 },
        done: { $sum: { $cond: [{ $eq: ["$status", "delivered"] }, 1, 0] } },
      },
    },
  ]);
  const byName = new Map(stats.map((s) => [s._id, s]));
  return agents.map((a) => {
    const s = byName.get(a.name) ?? { total: 0, done: 0 };
    return { id: a._id, name: a.name, total: s.total, done: s.done, zone: a.zone ?? null };
  });
};

const findOrder = (id) => Order.findOne({ $or: [{ _id: id }, { orderNumber: id }] });

export const updateTracking = async (orderId, body, req) => {
  const doc = await findOrder(orderId);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  const previousStatus = doc.status;
  if (previousStatus === "returned") {
    throw ApiError.conflict(
      "RETURN_IN_PROGRESS",
      "This order has an open return. Enter the return pickup's tracking on the Returns page.",
    );
  }
  doc.status = ORDER_STATUS_TO_DB[body.status];
  if (body.awb !== undefined) doc.awb = body.awb;
  if (body.courier !== undefined) doc.courier = body.courier;
  if (body.agent !== undefined) {
    doc.deliveryAgent = doc.deliveryAgent ?? {};
    doc.deliveryAgent.name = body.agent;
  }
  if (body.eta) doc.expectedDeliveryAt = new Date(body.eta);
  advanceTimeline(doc, doc.status);
  await doc.save();
  await notifyOrderStatus(doc, { previousStatus });
  await writeAudit({ req, action: "delivery.tracking", resource: "order", resourceId: doc._id, after: body });
  return toDelivery(doc.toObject());
};

export const assign = async (orderId, { agentId }, req) => {
  const doc = await findOrder(orderId);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Order not found");
  const agent = await AdminUser.findOne({ _id: agentId, role: "Delivery Agent" }).lean();
  if (!agent) throw ApiError.badRequest("VALIDATION_ERROR", "Agent not found or not a Delivery Agent");
  doc.deliveryAgent = {
    name: agent.name,
    phone: agent.phone,
    initials: agent.name
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join(""),
  };
  await doc.save();
  await writeAudit({ req, action: "delivery.assign", resource: "order", resourceId: doc._id, after: { agentId } });
  return toDelivery(doc.toObject());
};

/** Pull courier status for in-flight orders now (same as the cron job). */
export const syncShiprocket = async (req) => {
  const result = await syncTracking();
  await writeAudit({ req, action: "delivery.sync_shiprocket", resource: "system", meta: result });
  return result;
};
