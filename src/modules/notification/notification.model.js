import mongoose from "mongoose";
import { newNotificationId } from "../../utils/ids.js";

const { Schema } = mongoose;

const notificationSchema = new Schema(
  {
    _id: { type: String, default: newNotificationId },
    userId: { type: String, required: true, index: true },
    type: {
      type: String,
      enum: [
        "order_placed",
        "order_confirmed",
        "order_dispatched",
        "order_out_for_delivery",
        "order_delivered",
        "order_cancelled",
        "refund_processed",
        "promotion",
        "system",
      ],
      required: true,
    },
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
