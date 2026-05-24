import mongoose from "mongoose";
import { ulid } from "ulid";

const { Schema } = mongoose;

const newQuickReplyId = () => `qr_${ulid()}`;

const quickReplySchema = new Schema(
  {
    _id: { type: String, default: newQuickReplyId },
    label: { type: String, required: true, trim: true },
    text: { type: String, required: true, trim: true },
    createdBy: { type: String, default: null },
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

const QuickReply = mongoose.models.QuickReply || mongoose.model("QuickReply", quickReplySchema);
export default QuickReply;
