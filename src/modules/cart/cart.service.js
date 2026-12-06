import mongoose from "mongoose";
import { gstSummarySafe } from "../order/tax.summary.js";
import ApiError from "../../utils/ApiError.js";
import logger from "../../config/logger.js";
import Product from "../product/product.model.js";
import { evaluateCoupon } from "../coupon/coupon.service.js";
import Cart from "./cart.model.js";
import Address from "../address/address.model.js";
import { deliveryFor, getStoreSettings, lineWeightKg } from "../admin/settings/storeSettings.js";
import { buyableFilter, classifyCart, isTester } from "../testMode/testMode.service.js";

// `sanitizeFilter: true` (config/database.js) wraps raw operator objects like
// `{ $in: [...] }` in `$eq`, which breaks an `_id` lookup. mongoose.trusted()
// marks the operator as safe so the $in query runs as intended.
const idIn = (ids) => mongoose.trusted({ $in: ids });

// Delivery is priced from Settings → Shipping by cart weight and delivery state.

const getOrCreateCart = async (userId) => {
  const cart = await Cart.findOne({ userId });
  if (cart) return cart;
  return Cart.create({ userId, items: [] });
};

const variantOf = (product, variantId) => {
  if (!variantId) return null;
  return product.variants?.find((v) => v._id === variantId) ?? null;
};

const buildLine = (product, item, shipping) => {
  const variant = variantOf(product, item.variantId);
  const unitPrice = variant?.salePrice ?? product.salePrice;
  const mrp = variant?.mrp ?? product.mrp;
  const stock = variant?.stock ?? product.stock;
  return {
    id: item._id,
    productId: product._id,
    variantId: item.variantId,
    name: product.name,
    brand: product.brand,
    variantLabel: variant?.name ?? null,
    thumbnail: product.thumbnail ?? product.images?.[0] ?? null,
    unitPrice,
    mrp,
    qty: item.qty,
    lineTotal: unitPrice * item.qty,
    weightKg: lineWeightKg(product, item.qty, shipping),
    categoryId: product.categoryId ?? null,
    stock,
  };
};

/** Product and category ids a coupon's eligibility rules are checked against. */
export const couponContext = (lines) => ({
  productIds: lines.map((l) => l.productId),
  categoryIds: [...new Set(lines.map((l) => l.categoryId).filter(Boolean))],
});

/**
 * Evaluate the coupon saved on a cart. Returns `{ discount, code }` when it
 * still applies, or `{ discount: 0, code: null, notice }` when it no longer
 * does — `notice` carries the reason so the app can tell the customer their
 * coupon was removed instead of silently changing the total.
 *
 * Only a business rejection (an ApiError: below minimum, expired, used up…)
 * removes the coupon. A transient failure such as a dropped DB connection
 * keeps it, so a blip can't strip a valid discount.
 */
export const resolveCartCoupon = async ({ code, userId, subtotal, lines }) => {
  if (!code) return { discount: 0, code: null, notice: null };
  try {
    const result = await evaluateCoupon({ code, userId, subtotal, ...couponContext(lines) });
    return { discount: result.discount, code, notice: null };
  } catch (err) {
    if (!(err instanceof ApiError)) throw err;
    return {
      discount: 0,
      code: null,
      notice: { code, reason: err.code, message: err.message },
    };
  }
};

const buildSummary = async (lines, appliedCouponCode, userId, state, { testOnly = false } = {}) => {
  const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
  const weightKg = lines.reduce((s, l) => s + l.weightKg, 0);
  const priced = await deliveryFor({ subtotal, weightKg, state });
  // Test Mode orders ship free, so ₹10 really costs ₹10 (placeOrder matches).
  const shipping = testOnly ? { ...priced, delivery: 0, freeDelivery: true } : priced;
  const { delivery } = shipping;

  const { discount, code: coupon, notice } = await resolveCartCoupon({
    code: appliedCouponCode,
    userId,
    subtotal,
    lines,
  });

  const total = Math.max(0, subtotal + delivery - discount);
  // GST already contained in `total` — computed by the same code that prints
  // the invoice, so the cart, checkout and invoice can never disagree.
  const tax = await gstSummarySafe({
    items: lines,
    discount,
    delivery,
    total,
    // isIntraState reads address.state; the cart knows it only when priced for
    // a chosen address, otherwise the home-state rate applies.
    address: { state },
  });

  return {
    subtotal,
    delivery,
    discount,
    tax,
    appliedCouponCode: coupon,
    // Set only on the response in which a saved coupon stopped qualifying
    // (e.g. the customer lowered a quantity below the coupon's minimum).
    couponNotice: notice,
    total,
    deliveryBreakdown: shipping,
    currency: "INR",
    // No delivery estimate here: it was a hardcoded "Tomorrow by 8 PM" for
    // every address. The date is set per order by the admin (delivery ETA).
  };
};

/**
 * `state` prices delivery for a known address (checkout quote). Without it the
 * cart estimates from the customer's default address, or the in-state rate.
 */
const hydrate = async (cart, { state } = {}) => {
  const ids = cart.items.map((i) => i.productId);
  const [products, { shipping }, defaultAddress] = await Promise.all([
    ids.length ? Product.find({ _id: idIn(ids) }).lean() : [],
    getStoreSettings(),
    state === undefined && cart.userId
      ? Address.findOne({ userId: cart.userId, isDeleted: false, isDefault: true }).select("state").lean()
      : null,
  ]);
  const byId = Object.fromEntries(products.map((p) => [p._id, p]));
  const lines = cart.items
    .map((i) => (byId[i.productId] ? buildLine(byId[i.productId], i, shipping) : null))
    .filter(Boolean);
  const testOnly = lines.length > 0 && lines.every((l) => byId[l.productId]?.isTest);
  const summary = await buildSummary(
    lines,
    cart.appliedCouponCode,
    cart.userId,
    state === undefined ? (defaultAddress?.state ?? null) : state,
    { testOnly },
  );

  // The saved coupon no longer applies: remove it for real. Leaving it on the
  // cart (the old behaviour) hid it from the cart screen while checkout still
  // re-validated it, so the customer saw "Minimum order ₹499 required" on the
  // address step for a coupon the cart no longer showed as applied.
  if (summary.couponNotice && cart.appliedCouponCode) {
    const dropped = cart.appliedCouponCode;
    cart.appliedCouponCode = null;
    await Cart.updateOne({ _id: cart._id, appliedCouponCode: dropped }, { $set: { appliedCouponCode: null } }).catch(
      (err) => logger.warn({ err, cartId: cart._id }, "Could not clear an invalid cart coupon"),
    );
  }
  return { cartId: cart._id, items: lines, summary };
};

export const getCart = async (userId) => hydrate(await getOrCreateCart(userId));

export const addItem = async (userId, { productId, variantId = null, qty }) => {
  const product = await Product.findOne({ _id: productId, ...(await buyableFilter(userId)) }).lean();
  if (!product) throw ApiError.notFound("PRODUCT_NOT_FOUND");
  if (variantId && !product.variants.some((v) => v._id === variantId)) {
    throw ApiError.badRequest("VARIANT_NOT_FOUND", "Variant does not exist for this product");
  }
  const variant = product.variants.find((v) => v._id === variantId);
  const stock = variant?.stock ?? product.stock;
  if (qty > stock) throw ApiError.badRequest("OUT_OF_STOCK", `Only ${stock} in stock`);

  const cart = await getOrCreateCart(userId);
  // Only a tester can reach a test product, so this costs nothing for everyone else.
  if (product.isTest || (cart.items.length && (await isTester(userId)))) {
    const inCart = cart.items.length
      ? await Product.find({ _id: idIn(cart.items.map((i) => i.productId)) }).select("isTest").lean()
      : [];
    if (product.isTest || inCart.some((p) => p.isTest)) classifyCart([...inCart, product]);
  }
  const existing = cart.items.find(
    (i) => i.productId === productId && i.variantId === variantId,
  );
  if (existing) {
    if (existing.qty + qty > stock) throw ApiError.badRequest("OUT_OF_STOCK", `Only ${stock} in stock`);
    existing.qty += qty;
  } else {
    cart.items.push({ productId, variantId, qty });
  }
  await cart.save();
  return hydrate(cart);
};

export const updateItem = async (userId, itemId, qty) => {
  const cart = await getOrCreateCart(userId);
  const item = cart.items.id(itemId);
  if (!item) throw ApiError.notFound("CART_ITEM_NOT_FOUND");

  if (qty <= 0) {
    cart.items.pull(itemId);
  } else {
    const product = await Product.findById(item.productId).lean();
    if (!product) throw ApiError.notFound("PRODUCT_NOT_FOUND");
    const variant = product.variants.find((v) => v._id === item.variantId);
    const stock = variant?.stock ?? product.stock;
    if (qty > stock) throw ApiError.badRequest("OUT_OF_STOCK", `Only ${stock} in stock`);
    item.qty = qty;
  }
  await cart.save();
  return hydrate(cart);
};

export const removeItem = async (userId, itemId) => {
  const cart = await getOrCreateCart(userId);
  cart.items.pull(itemId);
  await cart.save();
  return hydrate(cart);
};

export const clear = async (userId) => {
  const cart = await getOrCreateCart(userId);
  cart.items = [];
  cart.appliedCouponCode = null;
  await cart.save();
  return hydrate(cart);
};

export const applyCoupon = async (userId, code) => {
  const cart = await getOrCreateCart(userId);
  const hydrated = await hydrate(cart);
  await evaluateCoupon({
    code,
    userId,
    subtotal: hydrated.summary.subtotal,
    ...couponContext(hydrated.items),
  });
  cart.appliedCouponCode = code.toUpperCase();
  await cart.save();
  return hydrate(cart);
};

export const removeCoupon = async (userId) => {
  const cart = await getOrCreateCart(userId);
  cart.appliedCouponCode = null;
  await cart.save();
  return hydrate(cart);
};

/**
 * Merge a list of guest-cart items (from the device) into the user's server cart.
 * Strategy per the guest-first auth spec (Rule 3): take the higher quantity when
 * the same productId+variantId is already in the server cart; otherwise add new
 * lines, clamped to the stock available at merge time. Out-of-stock or deleted
 * products are silently dropped (returned to the caller for diagnostics).
 */
export const mergeGuestCart = async (userId, guestItems = []) => {
  const dropped = [];
  if (!Array.isArray(guestItems) || guestItems.length === 0) {
    return { cart: await getCart(userId), dropped };
  }

  // Look up every distinct productId in one shot.
  const productIds = [...new Set(guestItems.map((i) => i.productId).filter(Boolean))];
  const products = productIds.length
    ? await Product.find({ _id: idIn(productIds), isActive: true }).lean()
    : [];
  const productById = Object.fromEntries(products.map((p) => [p._id, p]));

  const cart = await getOrCreateCart(userId);

  for (const guestItem of guestItems) {
    const product = productById[guestItem.productId];
    if (!product) {
      dropped.push({ productId: guestItem.productId, reason: "PRODUCT_NOT_FOUND" });
      continue;
    }

    const variantId = guestItem.variantId ?? null;
    if (variantId && !product.variants?.some((v) => v._id === variantId)) {
      dropped.push({ productId: guestItem.productId, variantId, reason: "VARIANT_NOT_FOUND" });
      continue;
    }

    const variant = product.variants?.find((v) => v._id === variantId);
    const stock = variant?.stock ?? product.stock;
    if (stock <= 0) {
      dropped.push({ productId: guestItem.productId, variantId, reason: "OUT_OF_STOCK" });
      continue;
    }

    const guestQty = Math.max(1, Math.min(99, Number(guestItem.qty) || 1));
    const existing = cart.items.find(
      (i) => i.productId === guestItem.productId && i.variantId === variantId,
    );

    if (existing) {
      existing.qty = Math.min(stock, Math.max(existing.qty, guestQty));
    } else {
      cart.items.push({
        productId: guestItem.productId,
        variantId,
        qty: Math.min(stock, guestQty),
      });
    }
  }

  await cart.save();
  return { cart: await hydrate(cart), dropped };
};

export { hydrate as hydrateCart, getOrCreateCart };
