import mongoose from "mongoose";
import { newNotificationId } from "../../../utils/ids.js";

const { Schema } = mongoose;

export const NOTIFICATION_TARGETS = ["all", "city", "inactive", "single"];

const pushNotificationSchema = new Schema(
  {
    _id: { type: String, default: newNotificationId },
    title: { type: String, required: true, trim: true },
    body: { type: String, required: true, trim: true },
    imageUrl: { type: String, default: null },
    deepLink: { type: String, default: null },
    target: { type: String, enum: NOTIFICATION_TARGETS, required: true },
    targetLabel: { type: String, default: "" },
    targetCities: { type: [String], default: [] },
    targetPhone: { type: String, default: null },
    sentAt: { type: Date, default: null },
    scheduledAt: { type: Date, default: null, index: true },
    // Distinguish the number of matching accounts from the subset that had a
    // registered device when FCM was dispatched.
    reachableRecipients: { type: Number, default: 0 },
    attemptedTokenCount: { type: Number, default: 0 },
    deliveredCount: { type: Number, default: 0 },
    openCount: { type: Number, default: 0 },
    failureReason: { type: String, default: null },
    totalRecipients: { type: Number, default: 0 },
    status: {
      type: String,
      enum: ["scheduled", "sending", "sent", "cancelled", "failed"],
      default: "scheduled",
      index: true,
    },
    sentBy: { type: String, default: null },
    idempotencyKey: { type: String, default: null, index: true, sparse: true },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret._id;
        return ret;
      },
    },
  },
);

const PushNotification =
  mongoose.models.PushNotification ||
  mongoose.model("PushNotification", pushNotificationSchema);
export default PushNotification;
