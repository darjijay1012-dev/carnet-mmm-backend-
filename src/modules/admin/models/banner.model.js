import mongoose from "mongoose";
import { newBannerId } from "../../../utils/ids.js";

const { Schema } = mongoose;

export const BANNER_POSITIONS = ["Home Hero", "Category", "Offers"];

const bannerSchema = new Schema(
  {
    _id: { type: String, default: newBannerId },
    title: { type: String, required: true, trim: true },
    imageUrl: { type: String, required: true },
    position: { type: String, enum: BANNER_POSITIONS, required: true, index: true },
    startDate: { type: Date, required: true },
    endDate: { type: Date, required: true },
    active: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0, index: true },
    deepLink: { type: String, default: null },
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

const Banner = mongoose.models.Banner || mongoose.model("Banner", bannerSchema);
export default Banner;
