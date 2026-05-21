import mongoose from "mongoose";

const { Schema } = mongoose;

const trendingSchema = new Schema(
  {
    term: { type: String, required: true, unique: true, index: true },
    hits: { type: Number, default: 0, index: true },
    lastSeenAt: { type: Date, default: () => new Date() },
  },
  { timestamps: true, versionKey: false },
);

const Trending = mongoose.models.TrendingSearch || mongoose.model("TrendingSearch", trendingSchema);
export default Trending;
