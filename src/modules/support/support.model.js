import mongoose from "mongoose";
import { newTicketId, newMessageId } from "../../utils/ids.js";

const { Schema } = mongoose;

const ticketMessageSchema = new Schema(
  {
    _id: { type: String, default: newMessageId },
    ticketId: { type: String, required: true, index: true },
    senderId: { type: String, required: true },
    senderRole: { type: String, enum: ["user", "agent", "system"], default: "user" },
    message: { type: String, required: true },
    attachments: { type: [String], default: [] },
  },
  { timestamps: true, versionKey: false },
);

const ticketSchema = new Schema(
  {
    _id: { type: String, default: newTicketId },
    userId: { type: String, required: true, index: true },
    subject: { type: String, required: true },
    category: {
      type: String,
      enum: ["delivery", "payment", "return", "feedback", "other"],
      required: true,
    },
    orderId: { type: String, default: null, index: true },
    status: {
      type: String,
      enum: ["open", "in_progress", "resolved", "closed"],
      default: "open",
      index: true,
    },
    lastMessageAt: { type: Date, default: () => new Date() },
    /**
     * Customer messages the admin has not opened yet. Incremented when the
     * customer writes, cleared when an agent opens or replies to the thread.
     * Drives the Inbox badge in the admin sidebar.
     */
    adminUnreadCount: { type: Number, default: 0 },
    lastAgentReplyAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false },
);

ticketSchema.index({ userId: 1, createdAt: -1 });
ticketSchema.index({ status: 1, lastMessageAt: -1 });

export const SupportMessage =
  mongoose.models.SupportMessage || mongoose.model("SupportMessage", ticketMessageSchema);
const SupportTicket =
  mongoose.models.SupportTicket || mongoose.model("SupportTicket", ticketSchema);

export default SupportTicket;
