import mongoose from "mongoose";
import { newBannerId } from "../../utils/ids.js";

const { Schema } = mongoose;

// Where a banner is shown. `home_hero` and `home_promo` are the home screen's
// two rails, `offers` is the Offers page; `category_feature` is reserved.
export const BANNER_PLACEMENTS = ["home_hero", "home_promo", "offers", "category_feature"];

// How a banner is shown at the top of the home page (see homeTop.js).
export const BANNER_LAYOUTS = ["picture", "header"];

/** The colours of a "header" banner, and how its picture stands in it. */
export const HEADER_LOOK = {
  background: "#FFC62E",
  // The soft-edged shape behind the picture, and the little star beside it
  // (null = no star).
  shape: "#FFFFFF",
  star: "#FF8F6B",
  // null = dark or light, whichever reads best on the background.
  button: null,
  // cutout – a picture without a background, standing in front of the shape;
  // photo  – an ordinary photo, as a tilted card with a white edge.
  picture: "cutout",
};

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
    // Optional: a banner with no image is rendered by the app as a text hero
    // (tag / title / subtitle / CTA) over its built-in artwork, which is how
    // the evergreen default banner is expressed.
    imageUrl: { type: String, default: null },
    // The admin panel's "CTA Text" — the label on the banner's button.
    ctaText: { type: String, default: null },
    deepLink: { type: String, default: null },
    theme: { type: String, default: null },
    layout: { type: String, enum: BANNER_LAYOUTS, default: "picture" },
    look: { type: Schema.Types.Mixed, default: null },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    // The evergreen banner that holds the hero slot whenever no campaign is
    // running. A scheduled campaign hides it for as long as it is live, and it
    // comes back by itself when the campaign ends.
    isDefault: { type: Boolean, default: false, index: true },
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
