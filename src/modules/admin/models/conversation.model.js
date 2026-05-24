import mongoose from "mongoose";
import { ulid } from "ulid";
import { newMessageId } from "../../../utils/ids.js";

const { Schema } = mongoose;

export const CONVERSATION_STATUSES = ["Open", "Resolved", "Bulk Inquiry"];

const newConversationId = () => `cv_${ulid()}`;

const attachmentSchema = new Schema(
  {
    url: { type: String, required: true },
    type: { type: String, enum: ["image", "file"], default: "file" },
  },
  { _id: false },
);

const messageSchema = new Schema(
  {
    _id: { type: String, default: newMessageId },
    from: { type: String, enum: ["customer", "admin"], required: true },
    senderId: { type: String, default: null },
    text: { type: String, default: "" },
    attachments: { type: [attachmentSchema], default: [] },
    timestamp: { type: Date, default: () => new Date() },
  },
  { _id: true, versionKey: false },
);

const quoteSchema = new Schema(
  {
    items: { type: [Schema.Types.Mixed], default: [] },
    validUntil: { type: Date, default: null },
    notes: { type: String, default: "" },
    total: { type: Number, default: 0 },
    createdBy: { type: String, default: null },
    createdAt: { type: Date, default: () => new Date() },
  },
  { _id: false },
);

const conversationSchema = new Schema(
  {
    _id: { type: String, default: newConversationId },
    customerId: { type: String, default: null, index: true },
    customer: { type: String, required: true, trim: true },
    customerPhone: { type: String, required: true, trim: true, index: true },
    avatarInitials: { type: String, default: "" },
    lastMessage: { type: String, default: "" },
    lastTime: { type: Date, default: () => new Date(), index: true },
    unreadCount: { type: Number, default: 0 },
    status: { type: String, enum: CONVERSATION_STATUSES, default: "Open", index: true },
    assignedTo: { type: String, default: null, index: true },
    messages: { type: [messageSchema], default: [] },
    quotes: { type: [quoteSchema], default: [] },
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

conversationSchema.index({ status: 1, lastTime: -1 });

const Conversation =
  mongoose.models.Conversation || mongoose.model("Conversation", conversationSchema);
export default Conversation;
