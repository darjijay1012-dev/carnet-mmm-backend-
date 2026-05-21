import mongoose from "mongoose";
import ApiError from "../../utils/ApiError.js";
import { buildCursorPage, decodeCursor } from "../../utils/pagination.js";
import Review from "./review.model.js";
import Product from "../product/product.model.js";
import Order from "../order/order.model.js";
import User from "../user/user.model.js";

const initialsOf = (name) =>
  (name ?? "U")
    .split(/\s+/)
    .map((w) => w[0])
    .filter(Boolean)
    .slice(0, 1)
    .join("")
    .toUpperCase();

const sortStage = (sort) => {
  switch (sort) {
    case "highest":
      return { rating: -1, createdAt: -1 };
    case "lowest":
      return { rating: 1, createdAt: -1 };
    default:
      return { createdAt: -1, _id: -1 };
  }
};

const recomputeProductRating = async (productId) => {
  const stats = await Review.aggregate([
    { $match: { productId, status: "approved" } },
    {
      $group: {
        _id: "$rating",
        count: { $sum: 1 },
      },
    },
  ]);
  const buckets = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let total = 0;
  let weighted = 0;
  for (const s of stats) {
    buckets[s._id] = s.count;
    total += s.count;
    weighted += s.count * s._id;
  }
  const average = total ? Math.round((weighted / total) * 10) / 10 : 0;
  await Product.updateOne(
    { _id: productId },
    { $set: { "rating.average": average, "rating.total": total, "rating.buckets": buckets } },
  );
};

export const listReviews = async (productId, query) => {
  const filter = { productId, status: "approved" };
  if (query.rating) filter.rating = query.rating;
  const cursor = decodeCursor(query.cursor);
  if (cursor?.createdAt) filter.createdAt = { $lt: new Date(cursor.createdAt) };

  const docs = await Review.find(filter).sort(sortStage(query.sort)).limit(query.limit + 1).lean();
  const { data, page } = buildCursorPage(docs, query.limit, { secondaryField: "createdAt" });
  return {
    data: data.map((r) => ({
      id: r._id,
      userName: r.userName,
      userInitial: r.userInitial,
      rating: r.rating,
      title: r.title,
      text: r.text,
      photos: r.photos,
      verifiedPurchase: r.verifiedPurchase,
      createdAt: r.createdAt,
    })),
    page,
  };
};

export const submitReview = async (userId, productId, payload) => {
  const product = await Product.findById(productId).lean();
  if (!product) throw ApiError.notFound("PRODUCT_NOT_FOUND");

  const user = await User.findById(userId).lean();
  if (!user) throw ApiError.notFound("USER_NOT_FOUND");

  let verifiedPurchase = false;
  if (payload.orderId) {
    const order = await Order.findOne({
      _id: payload.orderId,
      userId,
      "items.productId": productId,
      status: { $in: ["delivered"] },
    }).lean();
    verifiedPurchase = Boolean(order);
  }

  try {
    const doc = await Review.create({
      productId,
      userId,
      orderId: payload.orderId ?? null,
      userName: user.name ? `${user.name.split(" ")[0]} ${(user.name.split(" ")[1] ?? "").slice(0, 1)}.`.trim() : "Customer",
      userInitial: initialsOf(user.name),
      rating: payload.rating,
      title: payload.title ?? null,
      text: payload.text,
      photos: payload.photos ?? [],
      verifiedPurchase,
      status: "approved",
    });
    await recomputeProductRating(productId);
    return doc.toJSON();
  } catch (err) {
    if (err.code === 11000) {
      throw ApiError.conflict("DUPLICATE_REVIEW", "You have already reviewed this product");
    }
    throw err;
  }
};

export const editReview = async (userId, productId, reviewId, payload) => {
  const review = await Review.findOne({ _id: reviewId, productId, userId });
  if (!review) throw ApiError.notFound("REVIEW_NOT_FOUND");
  Object.assign(review, payload);
  await review.save();
  await recomputeProductRating(productId);
  return review.toJSON();
};

export const deleteReview = async (userId, productId, reviewId) => {
  const result = await Review.deleteOne({ _id: reviewId, productId, userId });
  if (result.deletedCount === 0) throw ApiError.notFound("REVIEW_NOT_FOUND");
  await recomputeProductRating(productId);
};
