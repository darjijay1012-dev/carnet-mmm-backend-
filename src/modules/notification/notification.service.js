import ApiError from "../../utils/ApiError.js";
import logger from "../../config/logger.js";
import { buildCursorPage, decodeCursor } from "../../utils/pagination.js";
import { sendPush } from "../../services/fcm.service.js";
import User from "../user/user.model.js";
import Notification from "./notification.model.js";

const toDTO = (n) => ({
  id: n._id,
  type: n.type,
  iconKey: n.iconKey,
  tintKey: n.tintKey,
  title: n.title,
  body: n.body,
  deepLink: n.deepLink,
  read: n.read,
  createdAt: n.createdAt,
});

export const list = async (userId, query) => {
  const filter = { userId };
  const cursor = decodeCursor(query.cursor);
  if (cursor?.createdAt) filter.createdAt = { $lt: new Date(cursor.createdAt) };

  const limit = query.limit ?? 20;
  const [docs, unreadCount] = await Promise.all([
    Notification.find(filter).sort({ createdAt: -1 }).limit(limit + 1).lean(),
    Notification.countDocuments({ userId, read: false }),
  ]);
  const { data, page } = buildCursorPage(docs, limit, { secondaryField: "createdAt" });
  return { data: data.map(toDTO), unreadCount, page };
};

export const markRead = async (userId, id) => {
  const updated = await Notification.findOneAndUpdate(
    { _id: id, userId, read: false },
    { $set: { read: true, readAt: new Date() } },
    { new: true },
  );
  if (!updated) throw ApiError.notFound("NOTIFICATION_NOT_FOUND");
  return toDTO(updated);
};

export const markAllRead = async (userId) => {
  await Notification.updateMany(
    { userId, read: false },
    { $set: { read: true, readAt: new Date() } },
  );
};

/** Internal helper used by other modules to enqueue a notification. */
export const enqueue = async ({ userId, type, title, body, deepLink, payload, iconKey, tintKey }) => {
  const doc = await Notification.create({
    userId,
    type,
    title,
    body,
    deepLink: deepLink ?? null,
    payload: payload ?? {},
    iconKey: iconKey ?? "bell",
    tintKey: tintKey ?? "primary",
  });

  // Best-effort FCM push to the user's registered devices. Never let a push
  // failure break the action that triggered this notification.
  try {
    const user = await User.findById(userId).select("pushTokens").lean();
    const tokens = (user?.pushTokens ?? []).map((t) => t.token).filter(Boolean);
    if (tokens.length) {
      const res = await sendPush(tokens, {
        title,
        body,
        imageUrl: payload?.imageUrl,
        data: { type, deepLink: deepLink ?? "", notificationId: String(doc._id) },
      });
      if (!res.skipped) {
        logger.info(
          { userId, type, ...res },
          "FCM push dispatched for user notification",
        );
      }
    }
  } catch (err) {
    logger.error({ err, userId, type }, "Failed to dispatch FCM push for notification");
  }

  return doc;
};
