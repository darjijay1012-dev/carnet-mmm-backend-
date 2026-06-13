import mongoose from "mongoose";
import { newCouponId } from "../../utils/ids.js";

const { Schema } = mongoose;

const couponSchema = new Schema(
  {
    _id: { type: String, default: newCouponId },
    code: { type: String, required: true, unique: true, uppercase: true, trim: true, index: true },
    title: { type: String, required: true },
    description: { type: String, default: "" },
    type: { type: String, enum: ["percent", "flat", "freeship"], default: "percent" },
    value: { type: Number, required: true, min: 0 },
    minOrder: { type: Number, default: 0 },
    maxDiscount: { type: Number, default: null },
    eligibleCategoryIds: { type: [String], default: [] },
    eligibleProductIds: { type: [String], default: [] },
    usageLimit: { type: Number, default: null },
    perUserLimit: { type: Number, default: 1 },
    usedCount: { type: Number, default: 0 },
    startsAt: { type: Date, default: () => new Date() },
    expiresAt: { type: Date, required: true, index: true },
    isActive: { type: Boolean, default: true, index: true },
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

const couponUsageSchema = new Schema(
  {
    couponId: { type: String, required: true, index: true },
    code: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    orderId: { type: String, default: null, index: true },
    discount: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false },
);

couponUsageSchema.index({ userId: 1, couponId: 1 });

export const CouponUsage =
  mongoose.models.CouponUsage || mongoose.model("CouponUsage", couponUsageSchema);

const Coupon = mongoose.models.Coupon || mongoose.model("Coupon", couponSchema);
export default Coupon;
