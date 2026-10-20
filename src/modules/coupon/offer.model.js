import mongoose from "mongoose";
import { newBannerId } from "../../utils/ids.js";

const { Schema } = mongoose;

// Where a banner is shown. `home_hero` and `home_promo` are the home screen's
// two rails, `offers` is the Offers page; `category_feature` is reserved.
export const BANNER_PLACEMENTS = ["home_hero", "home_promo", "offers", "category_feature"];

const bannerSchema = new Schema(
  {
    _id: { type: String, default: newBannerId },
    placement: {
      type: String,
      enum: BANNER_PLACEMENTS,
      required: true,
      index: true,
    },
    title: { type: String, required: true },
    subtitle: { type: String, default: null },
    tag: { type: String, default: null },
    imageUrl: { type: String, required: true },
    // The admin panel's "CTA Text" — the label on the banner's button.
    ctaText: { type: String, default: null },
    deepLink: { type: String, default: null },
    theme: { type: String, default: null },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    startsAt: { type: Date, default: () => new Date() },
    endsAt: { type: Date, default: null },
    // Admin deletes are soft, so every public query filters on this.
    deletedAt: { type: Date, default: null, index: true },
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
