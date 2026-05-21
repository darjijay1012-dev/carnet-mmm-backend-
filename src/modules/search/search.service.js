import Product from "../product/product.model.js";
import Category from "../category/category.model.js";
import User from "../user/user.model.js";
import Trending from "./trending.model.js";

const MAX_RECENT = 10;

export const suggestions = async (q) => {
  const term = q.trim();
  if (!term) return { suggestions: [] };
  const regex = new RegExp(`^${term.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`, "i");

  const [products, categories] = await Promise.all([
    Product.find({ name: regex, isActive: true }).select("_id name").limit(5).lean(),
    Category.find({ name: regex, isActive: true }).select("_id name").limit(3).lean(),
  ]);

  const suggestions = [
    ...products.map((p) => ({ type: "product", id: p._id, label: p.name })),
    ...categories.map((c) => ({ type: "category", id: c._id, label: c.name })),
    { type: "query", label: term.toLowerCase() },
  ];
  return { suggestions };
};

export const getRecent = async (userId) => {
  const user = await User.findById(userId).select("recentSearches").lean();
  return { data: user?.recentSearches ?? [] };
};

export const addRecent = async (userId, term) => {
  if (!term) return;
  await User.updateOne({ _id: userId }, { $pull: { recentSearches: term } });
  await User.updateOne(
    { _id: userId },
    {
      $push: {
        recentSearches: { $each: [term], $position: 0, $slice: MAX_RECENT },
      },
    },
  );
  await Trending.findOneAndUpdate(
    { term },
    { $inc: { hits: 1 }, $set: { lastSeenAt: new Date() } },
    { upsert: true },
  );
};

export const clearRecent = async (userId) => {
  await User.updateOne({ _id: userId }, { $set: { recentSearches: [] } });
};

export const trending = async () => {
  const top = await Trending.find().sort({ hits: -1, lastSeenAt: -1 }).limit(10).lean();
  return { data: top.map((t) => t.term) };
};
