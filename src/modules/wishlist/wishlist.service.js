import ApiError from "../../utils/ApiError.js";
import Wishlist from "./wishlist.model.js";
import Product from "../product/product.model.js";
import { productToCard } from "../product/product.service.js";
import * as cartService from "../cart/cart.service.js";

export const list = async (userId) => {
  const entries = await Wishlist.find({ userId }).sort({ addedAt: -1 }).lean();
  const ids = entries.map((e) => e.productId);
  const products = ids.length ? await Product.find({ _id: { $in: ids } }).lean() : [];
  const byId = Object.fromEntries(products.map((p) => [p._id, p]));
  const data = entries.map((e) => byId[e.productId]).filter(Boolean).map(productToCard);
  return { data, count: data.length };
};

export const add = async (userId, productId) => {
  const exists = await Product.exists({ _id: productId, isActive: true });
  if (!exists) throw ApiError.notFound("PRODUCT_NOT_FOUND");
  try {
    await Wishlist.create({ userId, productId });
  } catch (err) {
    if (err?.code !== 11000) throw err; // ignore "already in wishlist"
  }
  return list(userId);
};

export const remove = async (userId, productId) => {
  await Wishlist.deleteOne({ userId, productId });
};

export const moveAllToCart = async (userId) => {
  const entries = await Wishlist.find({ userId }).lean();
  const needChoice = [];
  for (const e of entries) {
    try {
      await cartService.addItem(userId, { productId: e.productId, qty: 1 });
    } catch (err) {
      // skip out-of-stock / missing products silently — the user still keeps wishlist clean below
      if (err?.code === "CHOICE_REQUIRED") needChoice.push(e.productId);
    }
  }
  // One with sizes or colours stays: only the customer can say which they want.
  await Wishlist.deleteMany({ userId, productId: { $nin: needChoice } });
  return cartService.getCart(userId);
};
