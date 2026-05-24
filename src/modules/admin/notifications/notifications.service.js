import PushNotification from "../models/pushNotification.model.js";
import User from "../../user/user.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";

const buildAudienceFilter = ({ target, cities, phone }) => {
  if (target === "all") return {};
  if (target === "city") return { city: { $in: cities ?? [] } };
  if (target === "single") return { phone };
  if (target === "inactive") {
    const days = new Date();
    days.setDate(days.getDate() - 30);
    return { $or: [{ lastLoginAt: { $lt: days } }, { lastLoginAt: null }] };
  }
  return {};
};

export const audienceCount = async ({ target, cities, phone }) => {
  const filter = buildAudienceFilter({
    target,
    cities: cities ? String(cities).split(",").map((s) => s.trim()).filter(Boolean) : [],
    phone,
  });
  const count = await User.countDocuments({ ...filter, isBlocked: false });
  return { count };
};

const targetLabel = ({ target, targetCities, targetPhone }, total) => {
  if (target === "all") return `All Users (${total})`;
  if (target === "city") return `Cities: ${(targetCities ?? []).join(", ")} (${total})`;
  if (target === "inactive") return `Inactive 30+ days (${total})`;
  if (target === "single") return `Single user ${targetPhone}`;
  return "—";
};

export const send = async (body, req) => {
  if (body.idempotencyKey) {
    const prior = await PushNotification.findOne({ idempotencyKey: body.idempotencyKey });
    if (prior) return prior.toJSON();
  }

  const audFilter = buildAudienceFilter({
    target: body.target,
    cities: body.targetCities,
    phone: body.targetPhone,
  });
  const totalRecipients = await User.countDocuments({ ...audFilter, isBlocked: false });

  const scheduled = !body.sendNow && body.scheduledAt;
  const doc = await PushNotification.create({
    title: body.title,
    body: body.body,
    imageUrl: body.imageUrl ?? null,
    deepLink: body.deepLink ?? null,
    target: body.target,
    targetLabel: targetLabel(body, totalRecipients),
    targetCities: body.targetCities ?? [],
    targetPhone: body.targetPhone ?? null,
    totalRecipients,
    sentAt: scheduled ? null : new Date(),
    scheduledAt: scheduled ? new Date(body.scheduledAt) : null,
    status: scheduled ? "scheduled" : "sent",
    sentBy: req?.admin?.id ?? null,
    idempotencyKey: body.idempotencyKey ?? null,
  });

  // Real implementation: dispatch via FCM (services/fcm.service.js) when scheduled time arrives.
  // For now we optimistically mark "delivered" === totalRecipients on send.
  if (!scheduled) {
    doc.deliveredCount = totalRecipients;
    await doc.save();
  }

  await writeAudit({
    req,
    action: "notification.send",
    resource: "notification",
    resourceId: doc._id,
    meta: { target: body.target, totalRecipients },
  });
  return doc.toJSON();
};

export const history = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const [docs, total] = await Promise.all([
    PushNotification.find().sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    PushNotification.countDocuments({}),
  ]);
  return {
    data: docs.map((d) => ({ ...d, id: d._id })),
    meta: buildMeta(page, limit, total),
  };
};

export const getById = async (id) => {
  const doc = await PushNotification.findById(id).lean();
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Notification not found");
  return { ...doc, id: doc._id };
};

export const schedule = async (body, req) =>
  send({ ...body, sendNow: false, scheduledAt: body.scheduledAt }, req);

export const stats = async (id) => {
  const doc = await PushNotification.findById(id).lean();
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Notification not found");
  const total = doc.totalRecipients ?? 0;
  const delivered = doc.deliveredCount ?? 0;
  const opens = doc.openCount ?? 0;
  const deliveryRate = total > 0 ? Number(((delivered / total) * 100).toFixed(2)) : 0;
  const openRate = delivered > 0 ? Number(((opens / delivered) * 100).toFixed(2)) : 0;
  return {
    id: doc._id,
    title: doc.title,
    target: doc.target,
    targetLabel: doc.targetLabel,
    totalRecipients: total,
    deliveredCount: delivered,
    openCount: opens,
    failedCount: Math.max(0, total - delivered),
    deliveryRate,
    openRate,
    status: doc.status,
    sentAt: doc.sentAt,
    scheduledAt: doc.scheduledAt,
  };
};

export const cancel = async (id, req) => {
  const doc = await PushNotification.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Notification not found");
  if (doc.status !== "scheduled") {
    throw ApiError.badRequest("INVALID_STATE", "Only scheduled notifications can be cancelled");
  }
  doc.status = "cancelled";
  await doc.save();
  await writeAudit({ req, action: "notification.cancel", resource: "notification", resourceId: id });
  return { cancelled: true };
};
