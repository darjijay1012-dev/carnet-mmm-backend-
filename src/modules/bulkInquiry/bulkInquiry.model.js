import mongoose from "mongoose";
import { newBulkInquiryId } from "../../utils/ids.js";

const { Schema } = mongoose;

const bulkInquirySchema = new Schema(
  {
    _id: { type: String, default: newBulkInquiryId },
    userId: { type: String, default: null, index: true },
    name: { type: String, required: true, trim: true },
    institution: { type: String, default: null },
    productsNeeded: { type: String, required: true },
    quantity: { type: String, default: null },
    requiredBy: { type: Date, default: null },
    phone: { type: String, required: true },
    email: { type: String, default: null },
    notes: { type: String, default: null },
    status: {
      type: String,
      enum: ["received", "contacted", "quoted", "closed"],
      default: "received",
      index: true,
    },
  },
  { timestamps: true, versionKey: false },
);

const BulkInquiry = mongoose.models.BulkInquiry || mongoose.model("BulkInquiry", bulkInquirySchema);
export default BulkInquiry;
