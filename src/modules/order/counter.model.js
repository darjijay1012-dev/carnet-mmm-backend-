import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Atomic sequence counters. One document per sequence, keyed by name.
 *
 * Used for invoice numbering, where gaps are acceptable but duplicates are not:
 * a tax invoice number must be unique for the financial year. `findOneAndUpdate`
 * with `$inc` is atomic at the document level, so concurrent generations get
 * distinct values even across processes — which a `countDocuments()`-derived
 * number cannot guarantee, since two requests can read the same count before
 * either writes.
 */
const counterSchema = new Schema(
  {
    _id: { type: String },
    seq: { type: Number, default: 0 },
  },
  { versionKey: false },
);

const Counter = mongoose.models.Counter || mongoose.model("Counter", counterSchema);
export default Counter;
