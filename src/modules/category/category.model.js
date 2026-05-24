import mongoose from "mongoose";
import { newCategoryId, newSubCategoryId } from "../../utils/ids.js";

const { Schema } = mongoose;

const subCategorySchema = new Schema(
  {
    _id: { type: String, default: newSubCategoryId },
    slug: { type: String, required: true },
    name: { type: String, required: true },
    icon: { type: String, default: null },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
  },
  { _id: true, versionKey: false },
);

const categorySchema = new Schema(
  {
    _id: { type: String, default: newCategoryId },
    slug: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true },
    icon: { type: String, default: null },
    tint: { type: String, default: null },
    sortOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true, index: true },
    featuredBanner: {
      imageUrl: { type: String, default: null },
      deepLink: { type: String, default: null },
    },
    subcategories: { type: [subCategorySchema], default: [] },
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

categorySchema.index({ "subcategories.slug": 1 });

const Category = mongoose.models.Category || mongoose.model("Category", categorySchema);
export default Category;
