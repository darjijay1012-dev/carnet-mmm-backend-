import mongoose from "mongoose";
import env from "../config/env.js";
import logger from "../config/logger.js";
import User from "../modules/user/user.model.js";
import Notification from "../modules/notification/notification.model.js";
import PushDispatch from "../modules/notification/pushDispatch.model.js";
import { sendPush } from "./fcm.service.js";

/**
 * The gate every automated marketing push goes through.
 *
 * A cron job decides *who is relevant*; this decides *who may actually be
 * contacted*. Keeping those separate means a new job cannot accidentally ignore
 * a customer's notification preferences or bypass the frequency cap — it never
 * calls sendPush directly.
 *
 * Transactional messages (order placed, out for delivery) deliberately do NOT
 * come through here: a delivery update is not marketing, and suppressing one
 * because the customer already got two deal alerts today would be wrong.
 */

const MS_DAY = 24 * 60 * 60 * 1000;

// `sanitizeFilter` is currently off (config/database.js), but it has been
// toggled before and wrapping costs nothing — these filters are built from
// server-side values, never from request JSON.
const t = (op) => mongoose.trusted(op);

/** Local hour in CRON_TIMEZONE, independent of the container's clock. */
export const localHour = (at = new Date()) =>
  Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone: env.CRON_TIMEZONE,
      hour: "2-digit",
      hour12: false,
    }).format(at),
  );

/**
 * Quiet hours wrap midnight (default 22:00 → 08:00), so this is a "start OR
 * end" test rather than the usual "start AND end" range check.
 */
export const isQuietHour = (at = new Date()) => {
  const start = env.PUSH_QUIET_HOURS_START;
  const end = env.PUSH_QUIET_HOURS_END;
  const h = localHour(at);
  if (start === end) return false;
  return start > end ? h >= start || h < end : h >= start && h < end;
};

const prefKeyFor = (preferenceKey) => `notificationPreferences.${preferenceKey}`;

/**
 * Deliver one campaign to a set of users.
 *
 * @param campaignKey    stable id for the job, e.g. "abandoned-cart"
 * @param recipients     [{ user, dedupeKey, title, body, deepLink, type, payload }]
 * @param preferenceKey  which notificationPreferences flag gates this campaign
 * @returns { sent, skipped, deferred }
 */
export const sendCampaignPush = async ({
  campaignKey,
  recipients,
  preferenceKey = "promotions",
  notificationType = "promotion",
  ignoreQuietHours = false,
}) => {
  if (!recipients.length) return { sent: 0, skipped: 0, deferred: 0 };

  if (!ignoreQuietHours && isQuietHour()) {
    // Deferred, not dropped: the job will find the same customers on its next
    // run inside the allowed window, and the dedupe ledger has no row yet.
    logger.info(
      { campaignKey, count: recipients.length, hour: localHour() },
      "Campaign push deferred — quiet hours.",
    );
    return { sent: 0, skipped: 0, deferred: recipients.length };
  }

  const userIds = [...new Set(recipients.map((r) => r.user._id ?? r.user.id ?? r.user))];

  // 1. Eligible users: not blocked, opted in, and reachable.
  const eligible = await User.find({
    _id: t({ $in: userIds }),
    isBlocked: false,
    [prefKeyFor(preferenceKey)]: true,
    "pushTokens.0": t({ $exists: true }),
  })
    .select("_id pushTokens")
    .lean();

  const tokensByUser = new Map(
    eligible.map((u) => [u._id, (u.pushTokens ?? []).map((t) => t.token).filter(Boolean)]),
  );

  let candidates = recipients.filter((r) => tokensByUser.has(r.user._id ?? r.user.id ?? r.user));

  // 2. Already told them this exact thing.
  const dedupeKeys = candidates.map((r) => r.dedupeKey);
  const already = await PushDispatch.find({
    userId: t({ $in: [...tokensByUser.keys()] }),
    dedupeKey: t({ $in: dedupeKeys }),
  })
    .select("userId dedupeKey")
    .lean();
  const seen = new Set(already.map((d) => `${d.userId}::${d.dedupeKey}`));
  candidates = candidates.filter((r) => !seen.has(`${r.user._id ?? r.user}::${r.dedupeKey}`));

  // 3. Daily frequency cap, counted across every campaign.
  const since = new Date(Date.now() - MS_DAY);
  const todayCounts = await PushDispatch.aggregate([
    { $match: { userId: { $in: candidates.map((r) => r.user._id ?? r.user) }, sentAt: { $gte: since } } },
    { $group: { _id: "$userId", n: { $sum: 1 } } },
  ]);
  const countByUser = new Map(todayCounts.map((c) => [c._id, c.n]));
  const capped = candidates.filter(
    (r) => (countByUser.get(r.user._id ?? r.user) ?? 0) < env.PUSH_MAX_PER_USER_PER_DAY,
  );

  const skipped = recipients.length - capped.length;
  if (!capped.length) return { sent: 0, skipped, deferred: 0 };

  // 4. Claim the dedupe rows BEFORE sending. If the send then fails the customer
  //    simply misses one campaign; claiming after a send risks the opposite —
  //    a crash between send and write means they get it again next run.
  const claimed = [];
  for (const r of capped) {
    const uid = r.user._id ?? r.user;
    try {
      await PushDispatch.create({ userId: uid, campaignKey, dedupeKey: r.dedupeKey });
      claimed.push(r);
    } catch (err) {
      // 11000 = another run of this job claimed it first. Expected, not an error.
      if (err?.code !== 11000) throw err;
    }
  }
  if (!claimed.length) return { sent: 0, skipped, deferred: 0 };

  // 5. Deliver, and mirror into the in-app feed so the message is visible even
  //    when FCM is unconfigured or the device token is stale.
  let sent = 0;
  for (const r of claimed) {
    const uid = r.user._id ?? r.user;
    const tokens = tokensByUser.get(uid) ?? [];
    const result = await sendPush(tokens, {
      title: r.title,
      body: r.body,
      imageUrl: r.imageUrl,
      data: { deepLink: r.deepLink ?? "", campaign: campaignKey },
    });
    if (result.successCount > 0) sent += 1;
  }

  await Notification.insertMany(
    claimed.map((r) => ({
      userId: r.user._id ?? r.user,
      type: r.type ?? notificationType,
      iconKey: r.iconKey ?? "bell",
      tintKey: r.tintKey ?? "primary",
      title: r.title,
      body: r.body,
      deepLink: r.deepLink ?? null,
      payload: r.payload ?? {},
    })),
    { ordered: false },
  ).catch((err) => logger.error({ err, campaignKey }, "In-app feed write failed for campaign."));

  logger.info({ campaignKey, sent, claimed: claimed.length, skipped }, "Campaign push dispatched.");
  return { sent, skipped, deferred: 0 };
};
