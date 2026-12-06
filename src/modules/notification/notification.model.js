import mongoose from "mongoose";
import { newNotificationId } from "../../utils/ids.js";

const { Schema } = mongoose;

/**
 * SOURCE OF TRUTH for notification types across all three codebases.
 *
 * Mirrored verbatim in:
 *   carnet_mmm_app/lib/core/notifications/notification_type.dart
 *   carnet_mmm_admin/lib/types/notification.ts
 *
 * Append only — never rename or remove a value. Documents keep whatever value
 * they were written with, and both clients fall back to a generic bell for any
 * type they don't recognise, so a newer backend can't break an older client.
 */
export const NOTIFICATION_TYPES = [
  // --- original set ---
  "order_placed",
  "order_confirmed",
  "order_dispatched",
  "order_out_for_delivery",
  "order_delivered",
  "order_cancelled",
  "refund_processed",
  "promotion",
  "system",
  // --- added 2026-07-20 ---
  "order_packed",
  "payment_success",
  "payment_failed",
  "coupon_new",
  "return_requested",
  "return_approved",
  "cart_reminder",
  // --- added 2026-09-22: marketing automation (src/jobs/*) ---
  "price_drop",
  "back_in_stock",
  "new_arrivals",
  "coupon_expiring",
  "deal_digest",
  "flash_sale",
  "win_back",
  "birthday",
  "reorder_reminder",
  // --- added for the admin Inbox: an agent answered a support ticket ---
  "support_reply",
  "review_request",
  // --- added 2026-09-27: return desk outcomes ---
  "return_rejected",
  "refund_initiated",
  // --- added 2026-09-28: return pickup tracking ---
  "return_pickup_scheduled",
  "return_picked",
  "return_received",
  // --- added 2026-11-29: Razorpay rejected a refund; the team is retrying ---
  "refund_delayed",
  // --- added 2026-12-06: bulk requests (quote / invoice / payment updates) ---
  "bulk_request",
];

const notificationSchema = new Schema(
  {
    _id: { type: String, default: newNotificationId },
    userId: { type: String, required: true, index: true },
    type: { type: String, enum: NOTIFICATION_TYPES, required: true },
    iconKey: { type: String, default: "bell" },
    tintKey: { type: String, default: "primary" },
    title: { type: String, required: true },
    body: { type: String, required: true },
    deepLink: { type: String, default: null },
    payload: { type: Schema.Types.Mixed, default: {} },
    read: { type: Boolean, default: false, index: true },
    readAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

notificationSchema.index({ userId: 1, createdAt: -1 });
notificationSchema.index(
  { userId: 1, read: 1, createdAt: -1 },
  { partialFilterExpression: { read: false } },
);

const Notification =
  mongoose.models.Notification || mongoose.model("Notification", notificationSchema);

export default Notification;
