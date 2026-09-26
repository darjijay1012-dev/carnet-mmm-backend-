import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Last price we told customers about, per product.
 *
 * A price-drop alert needs a "before" to compare against, and the Product
 * document only ever holds "now". Writing the snapshot as part of the alert job
 * — after it decides who to notify — means each drop is announced exactly once:
 * the next run compares against the new, lower price and finds no further drop.
 */
const priceSnapshotSchema = new Schema(
  {
    _id: { type: String }, // productId
    salePrice: { type: Number, required: true },
    capturedAt: { type: Date, default: () => new Date() },
  },
  { versionKey: false, _id: false },
);

const PriceSnapshot =
  mongoose.models.PriceSnapshot || mongoose.model("PriceSnapshot", priceSnapshotSchema);
export default PriceSnapshot;
