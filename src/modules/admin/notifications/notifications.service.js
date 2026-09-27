import PushNotification from "../models/pushNotification.model.js";
import AdminNotification from "../models/adminNotification.model.js";
import Notification from "../../notification/notification.model.js";
import User from "../../user/user.model.js";
import ApiError from "../../../utils/ApiError.js";
import logger from "../../../config/logger.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";
import { sendPush } from "../../../services/fcm.service.js";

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

/**
 * Fan a broadcast out to the per-user in-app notification feed (the mobile
 * app's bell). This is what makes admin push visible in the app even when FCM
 * is not configured — the app polls `GET /notifications` and shows these.
 *
 * Written in batches so a broadcast to "all users" can't blow up memory.
 * Best-effort: never throws, so a feed-write hiccup can't fail the send.
 */
const fanOutInApp = async (doc, audFilter) => {
  try {
    const cursor = User.find({ ...audFilter, isBlocked: false })
      .select("_id")
      .lean()
      .cursor();

    const BATCH = 1000;
    let batch = [];
    let total = 0;
    const flush = async () => {
      if (!batch.length) return;
      await Notification.insertMany(
        batch.map((u) => ({
          userId: u._id,
          type: "promotion",
          iconKey: "bell",
          tintKey: "primary",
          title: doc.title,
          body: doc.body,
          deepLink: doc.deepLink ?? null,
          payload: doc.imageUrl ? { imageUrl: doc.imageUrl } : {},
        })),
        { ordered: false },
      );
      total += batch.length;
      batch = [];
    };

    for await (const u of cursor) {
      batch.push(u);
      if (batch.length >= BATCH) await flush();
    }
    await flush();
    if (total)
      logger.info(
        { notificationId: doc._id, total },
        "Broadcast written to in-app feed.",
      );
  } catch (err) {
    logger.error(
      { err, notificationId: doc._id },
      "Failed to write broadcast to in-app feed.",
    );
  }
};

export const audienceCount = async ({ target, cities, phone }) => {
  const filter = buildAudienceFilter({
    target,
    cities: cities
      ? String(cities)
          .split(",")
          .map((s) => s.trim())
          .filter(Boolean)
      : [],
    phone,
  });
  const [count, reachableRecipients] = await Promise.all([
    User.countDocuments({ ...filter, isBlocked: false }),
    User.countDocuments({
      ...filter,
      isBlocked: false,
      "pushTokens.0": { $exists: true },
    }),
  ]);
  return { count, reachableRecipients };
};

const targetLabel = ({ target, targetCities, targetPhone }, total) => {
  if (target === "all") return `All Users (${total})`;
  if (target === "city")
    return `Cities: ${(targetCities ?? []).join(", ")} (${total})`;
  if (target === "inactive") return `Inactive 30+ days (${total})`;
  if (target === "single") return `Single user ${targetPhone}`;
  return "—";
};

const failureReasonFor = (result, recipientCount) => {
  if (recipientCount === 0)
    return "No active users matched the selected audience.";
  if (result.reason === "no_device_tokens") {
    return "No registered device tokens in the selected audience.";
  }
  if (result.reason === "fcm_unavailable") {
    return "Firebase Cloud Messaging is unavailable on the backend.";
  }
  if (result.failureCount > 0) {
    const codes = result.failureCodes?.length
      ? ` (${result.failureCodes.join(", ")})`
      : "";
    return `${result.failureCount} device token(s) were rejected by FCM${codes}.`;
  }
  return null;
};

/**
 * Send a broadcast to registered devices and preserve an honest record of the
 * outcome. `totalRecipients` is the selected audience, not the number of
 * phones that can receive FCM, so the two counts must never be conflated.
 */
const dispatchPush = async (doc, audFilter) => {
  const recipients = await User.find({ ...audFilter, isBlocked: false })
    .select("pushTokens")
    .lean();
  const reachableRecipients = recipients.filter((u) =>
    (u.pushTokens ?? []).some((t) => t.token),
  ).length;
  const tokens = recipients
    .flatMap((u) => (u.pushTokens ?? []).map((t) => t.token))
    .filter(Boolean);

  const result = await sendPush(tokens, {
    title: doc.title,
    body: doc.body,
    imageUrl: doc.imageUrl ?? undefined,
    data: { deepLink: doc.deepLink ?? "", notificationId: String(doc._id) },
  });

  doc.reachableRecipients = reachableRecipients;
  doc.attemptedTokenCount = tokens.length;
  doc.deliveredCount = result.successCount;
  doc.failureReason = failureReasonFor(result, recipients.length);
  doc.status = result.successCount > 0 ? "sent" : "failed";

  logger[result.successCount > 0 ? "info" : "warn"](
    {
      notificationId: doc._id,
      reachableRecipients,
      attemptedTokenCount: tokens.length,
      ...result,
    },
    result.successCount > 0
      ? "Admin push notification accepted by FCM."
      : "Admin push notification was not accepted by FCM.",
  );
  return result;
};

export const send = async (body, req) => {
  if (body.idempotencyKey) {
    const prior = await PushNotification.findOne({
      idempotencyKey: body.idempotencyKey,
    });
    if (prior) return prior.toJSON();
  }

  const audFilter = buildAudienceFilter({
    target: body.target,
    cities: body.targetCities,
    phone: body.targetPhone,
  });
  const totalRecipients = await User.countDocuments({
    ...audFilter,
    isBlocked: false,
  });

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

  // Dispatch immediately unless this is a scheduled send (those are delivered
  // by the scheduler when their time arrives).
  if (!scheduled) {
    await dispatchPush(doc, audFilter);
    await doc.save();

    // Always mirror the broadcast into the in-app feed so users see it in the
    // app regardless of whether FCM push was delivered.
    await fanOutInApp(doc, audFilter);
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

/**
 * Deliver any scheduled pushes whose time has arrived. Called by the backend
 * scheduler (cron). Without this, notifications created via "schedule" stayed
 * in `scheduled` forever and were never sent.
 */
export const dispatchDuePushNotifications = async () => {
  const now = new Date();
  const due = await PushNotification.find({
    status: "scheduled",
    scheduledAt: { $lte: now },
  }).limit(25);

  let dispatched = 0;
  for (const doc of due) {
    const audFilter = buildAudienceFilter({
      target: doc.target,
      cities: doc.targetCities,
      phone: doc.targetPhone,
    });
    doc.sentAt = new Date();
    // eslint-disable-next-line no-await-in-loop
    await dispatchPush(doc, audFilter);
    // eslint-disable-next-line no-await-in-loop
    await doc.save();

    // Mirror into the per-user in-app feed (bell), same as immediate sends.
    // eslint-disable-next-line no-await-in-loop
    await fanOutInApp(doc, audFilter);

    // eslint-disable-next-line no-await-in-loop
    await createAdminNotification({
      type: "push",
      title: `Scheduled push sent: ${doc.title}`,
      message: `Accepted by FCM for ${doc.deliveredCount}/${doc.attemptedTokenCount} device(s)`,
      link: "/notifications",
      severity: "success",
      dedupeKey: `push-sent-${doc._id}`,
    });
    dispatched += 1;
  }
  if (dispatched)
    logger.info({ dispatched }, "Dispatched scheduled push notifications.");
  return dispatched;
};

export const history = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const [docs, total] = await Promise.all([
    PushNotification.find()
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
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
  const attempted = doc.attemptedTokenCount ?? 0;
  const reachable = doc.reachableRecipients ?? 0;
  const opens = doc.openCount ?? 0;
  const deliveryRate =
    attempted > 0 ? Number(((delivered / attempted) * 100).toFixed(2)) : 0;
  const openRate =
    delivered > 0 ? Number(((opens / delivered) * 100).toFixed(2)) : 0;
  return {
    id: doc._id,
    title: doc.title,
    target: doc.target,
    targetLabel: doc.targetLabel,
    totalRecipients: total,
    reachableRecipients: reachable,
    attemptedTokenCount: attempted,
    deliveredCount: delivered,
    openCount: opens,
    failedCount: Math.max(0, attempted - delivered),
    failureReason: doc.failureReason ?? null,
    deliveryRate,
    openRate,
    status: doc.status,
    sentAt: doc.sentAt,
    scheduledAt: doc.scheduledAt,
  };
};

/* ------------------------------------------------------------------ *
 * In-app admin notification feed (the top-bar bell).                   *
 * These are generated by the scheduler (see services/scheduler.js) and *
 * read here. They are separate from customer push notifications above. *
 * ------------------------------------------------------------------ */

/**
 * Insert an admin alert. When `dedupeKey` is provided we upsert so the same
 * event (e.g. low stock for one product within a window) isn't duplicated.
 * Returns the created doc, or null when a duplicate was suppressed.
 */
export const createAdminNotification = async ({
  type = "system",
  title,
  message = "",
  link = null,
  severity = "info",
  dedupeKey = null,
  meta = {},
}) => {
  if (!title) return null;
  if (dedupeKey) {
    const existing = await AdminNotification.findOne({ dedupeKey });
    if (existing) return null;
  }
  try {
    return await AdminNotification.create({
      type,
      title,
      message,
      link,
      severity,
      dedupeKey,
      meta,
    });
  } catch (err) {
    // A unique race on dedupeKey is fine — the alert already exists.
    if (err?.code === 11000) return null;
    throw err;
  }
};

export const feed = async (q) => {
  const { page, limit, skip } = parsePagination(q, {
    defLimit: 20,
    maxLimit: 50,
  });
  const filter = {};
  if (q.unread === "true" || q.unread === true) filter.read = false;
  const [docs, total, unread] = await Promise.all([
    AdminNotification.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(limit)
      .lean(),
    AdminNotification.countDocuments(filter),
    AdminNotification.countDocuments({ read: false }),
  ]);
  return {
    data: docs.map((d) => ({ ...d, id: d._id })),
    meta: { ...buildMeta(page, limit, total), unread },
  };
};

export const feedUnreadCount = async () => ({
  count: await AdminNotification.countDocuments({ read: false }),
});

export const markFeedRead = async (id) => {
  const doc = await AdminNotification.findByIdAndUpdate(
    id,
    { $set: { read: true, readAt: new Date() } },
    { new: true },
  ).lean();
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Notification not found");
  return { ...doc, id: doc._id };
};

export const markAllFeedRead = async () => {
  const result = await AdminNotification.updateMany(
    { read: false },
    { $set: { read: true, readAt: new Date() } },
  );
  return { updated: result.modifiedCount ?? 0 };
};

export const cancel = async (id, req) => {
  const doc = await PushNotification.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Notification not found");
  if (doc.status !== "scheduled") {
    throw ApiError.badRequest(
      "INVALID_STATE",
      "Only scheduled notifications can be cancelled",
    );
  }
  doc.status = "cancelled";
  await doc.save();
  await writeAudit({
    req,
    action: "notification.cancel",
    resource: "notification",
    resourceId: id,
  });
  return { cancelled: true };
};
