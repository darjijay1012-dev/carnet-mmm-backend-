import mongoose from "mongoose";
import { newBannerId } from "../../utils/ids.js";

const { Schema } = mongoose;

const bannerSchema = new Schema(
  {
    _id: { type: String, default: newBannerId },
    placement: {
      type: String,
      enum: ["home_hero", "home_promo", "offers", "category_feature"],
      required: true,
      index: true,
    },
    title: { type: String, required: true },
    subtitle: { type: String, default: null },
    tag: { type: String, default: null },
    imageUrl: { type: String, required: true },
    deepLink: { type: String, default: null },
    theme: { type: String, default: null },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    startsAt: { type: Date, default: () => new Date() },
    endsAt: { type: Date, default: null },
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

const flashSaleSchema = new Schema(
  {
    title: { type: String, required: true },
    endsAt: { type: Date, required: true },
    ctaCollection: { type: String, required: true },
    isActive: { type: Boolean, default: true, index: true },
  },
  { timestamps: true, versionKey: false },
);

export const FlashSale =
  mongoose.models.FlashSale || mongoose.model("FlashSale", flashSaleSchema);

const Banner = mongoose.models.Banner || mongoose.model("Banner", bannerSchema);
export default Banner;
