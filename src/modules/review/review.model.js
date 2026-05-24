import mongoose from "mongoose";
import { newReviewId } from "../../utils/ids.js";

const { Schema } = mongoose;

const reviewSchema = new Schema(
  {
    _id: { type: String, default: newReviewId },
    productId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    userName: { type: String, required: true },
    userInitial: { type: String, required: true },
    orderId: { type: String, default: null, index: true },
    rating: { type: Number, required: true, min: 1, max: 5 },
    title: { type: String, default: null },
    text: { type: String, required: true, maxlength: 2000 },
    photos: { type: [String], default: [] },
    verifiedPurchase: { type: Boolean, default: false },
    status: {
      type: String,
      enum: ["approved", "pending_moderation", "rejected", "flagged", "pending"],
      default: "approved",
      index: true,
    },
    // Admin moderation extensions
    rejectReason: { type: String, default: null },
    flagReason: { type: String, default: null },
    adminReply: {
      text: { type: String, default: null },
      repliedBy: { type: String, default: null },
      repliedAt: { type: Date, default: null },
    },
    deletedAt: { type: Date, default: null, index: true },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret._id;
        delete ret.userId;
        return ret;
      },
    },
  },
);

reviewSchema.index({ productId: 1, userId: 1, orderId: 1 }, { unique: true });
reviewSchema.index({ productId: 1, createdAt: -1 });

const Review = mongoose.models.Review || mongoose.model("Review", reviewSchema);
export default Review;
