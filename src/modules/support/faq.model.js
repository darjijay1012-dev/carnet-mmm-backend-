import mongoose from "mongoose";
import { newFaqId } from "../../utils/ids.js";

const { Schema } = mongoose;

const faqSchema = new Schema(
  {
    _id: { type: String, default: newFaqId },
    category: {
      type: String,
      enum: ["delivery", "orders", "payments", "returns", "account", "general"],
      required: true,
      index: true,
    },
    question: { type: String, required: true },
    answer: { type: String, required: true },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true, versionKey: false },
);

const Faq = mongoose.models.Faq || mongoose.model("Faq", faqSchema);
export default Faq;
