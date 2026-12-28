import mongoose from "mongoose";
import { newProductId, newVariantId } from "../../utils/ids.js";
import { colorStock, hasColors } from "./variants.js";

const { Schema } = mongoose;

const variantSchema = new Schema(
  {
    _id: { type: String, default: newVariantId },
    // "color" = one of the product's colours (see variants.js). Null on
    // variants saved before colours existed.
    type: { type: String, default: null },
    name: { type: String, required: true },
    sku: { type: String, default: null },
    salePrice: { type: Number, required: true, min: 0 },
    mrp: { type: Number, default: null, min: 0 },
    stock: { type: Number, default: 0, min: 0 },
    // Swatch shown in the app, "#RRGGBB".
    colorHex: { type: String, default: null },
    // This colour's own photos, first one is its thumbnail.
    images: { type: [String], default: [] },
    attributes: { type: Schema.Types.Mixed, default: {} },
  },
  { _id: true, versionKey: false },
);

const specSchema = new Schema(
  {
    key: { type: String, required: true },
    value: { type: String, required: true },
  },
  { _id: false },
);

const productSchema = new Schema(
  {
    _id: { type: String, default: newProductId },
    slug: { type: String, required: true, unique: true, index: true },
    name: { type: String, required: true, trim: true },
    brand: { type: String, required: true, trim: true, index: true },
    description: { type: String, default: "" },
    categoryId: { type: String, required: true, index: true },
    subcategoryId: { type: String, default: null, index: true },

    mrp: { type: Number, required: true, min: 0 },
    salePrice: { type: Number, required: true, min: 0 },
    stock: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true, index: true },
    // Admin Test Mode product (₹10 / ₹20). Always stored with isActive false, so
    // every public listing, search, feed and cron skips it; only accounts on
    // the Test Mode tester list can see and buy it (modules/testMode).
    isTest: { type: Boolean, default: false, index: true },

    // GST classification. Deliberately null by default and never backfilled with
    // a guess — a wrong HSN code or rate on a filed invoice is a compliance
    // problem, so an unset value must fall back visibly rather than silently
    // inherit something plausible. Entered per-product by the store.
    hsnCode: { type: String, default: null },
    gstRate: { type: Number, default: null },

    // Shipping weight of one unit, in kg. Drives the weight-based delivery
    // charge; null falls back to Settings → Shipping → defaultProductWeightKg.
    weightKg: { type: Number, default: null, min: 0 },

    images: { type: [String], default: [] },
    thumbnail: { type: String, default: null },

    // Admin-panel extensions
    sku: { type: String, default: null, index: true, sparse: true },
    featured: { type: Boolean, default: false, index: true },
    bestSeller: { type: Boolean, default: false },
    newArrival: { type: Boolean, default: false },
    lowStockThreshold: { type: Number, default: 5, min: 0 },
    lastRestockedAt: { type: Date, default: null },

    rating: {
      average: { type: Number, default: 0, min: 0, max: 5 },
      total: { type: Number, default: 0, min: 0 },
      buckets: {
        1: { type: Number, default: 0 },
        2: { type: Number, default: 0 },
        3: { type: Number, default: 0 },
        4: { type: Number, default: 0 },
        5: { type: Number, default: 0 },
      },
    },

    badges: { type: [String], default: [] },
    isNew: { type: Boolean, default: false },
    tags: { type: [String], default: [], index: true },
    collections: { type: [String], default: [], index: true },

    specifications: { type: [specSchema], default: [] },
    features: { type: [String], default: [] },

    variants: { type: [variantSchema], default: [] },
    relatedProductIds: { type: [String], default: [] },

    freeShippingAt: { type: Number, default: 500 },
    returnPolicyDays: { type: Number, default: 7 },

    salesCount: { type: Number, default: 0, index: true },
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

// A product in colours has exactly as much stock as its colours put together,
// however it is saved (admin form, inventory page, duplicate, scripts).
productSchema.pre("validate", function keepColorStockInStep() {
  if (hasColors(this)) this.stock = colorStock(this);
});

productSchema.index({ name: "text", brand: "text", tags: "text" });
productSchema.index({ categoryId: 1, subcategoryId: 1, isActive: 1, stock: -1 });
productSchema.index({ salePrice: 1 });
productSchema.index({ createdAt: -1 });

productSchema.virtual("discountPercent").get(function () {
  if (!this.mrp || this.mrp <= this.salePrice) return 0;
  return Math.round(((this.mrp - this.salePrice) / this.mrp) * 100);
});

productSchema.virtual("isOutOfStock").get(function () {
  return (this.stock ?? 0) <= 0;
});

const Product = mongoose.models.Product || mongoose.model("Product", productSchema);
export default Product;
