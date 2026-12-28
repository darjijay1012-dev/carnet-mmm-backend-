import mongoose from "mongoose";
import Product from "./product.model.js";
import { CHOICE_TYPES } from "./variants.js";

/**
 * Put `qty` units of an order line back on the shelf (positive) or take them
 * off it (negative). The one place stock moves for an order, so the stock of
 * one size or colour and its product's total can never drift apart.
 *
 * `sold` moves the product's sales count by that much.
 */
export const moveStock = async ({ productId, variantId = null, qty, sold = 0 }, { session = null } = {}) => {
  const opts = session ? { session } : {};
  const sales = sold ? { salesCount: sold } : {};
  if (!variantId) {
    return Product.updateOne({ _id: productId }, { $inc: { stock: qty, ...sales } }, opts);
  }
  // A choice (size, colour…) counts towards the product's total as well.
  const choice = await Product.updateOne(
    { _id: productId, variants: mongoose.trusted({ $elemMatch: { _id: variantId, type: { $in: CHOICE_TYPES } } }) },
    { $inc: { "variants.$.stock": qty, stock: qty, ...sales } },
    opts,
  );
  if (choice.matchedCount) return choice;
  return Product.updateOne(
    { _id: productId, "variants._id": variantId },
    { $inc: { "variants.$.stock": qty, ...sales } },
    opts,
  );
};

/** Add an order's quantities to its products' sales counts. */
export const countSales = async (items, { session = null } = {}) => {
  for (const item of items ?? []) {
    // eslint-disable-next-line no-await-in-loop
    await Product.updateOne(
      { _id: item.productId },
      { $inc: { salesCount: item.qty } },
      session ? { session } : {},
    );
  }
};

/** Move every line of an order: `sign` +1 returns them, -1 takes them. */
export const moveOrderStock = async (items, sign, { withSales = false, session = null } = {}) => {
  for (const item of items ?? []) {
    // One at a time: a transaction cannot run operations in parallel.
    // eslint-disable-next-line no-await-in-loop
    await moveStock(
      {
        productId: item.productId,
        variantId: item.variantId ?? null,
        qty: sign * item.qty,
        sold: withSales ? -sign * item.qty : 0,
      },
      { session },
    );
  }
};
