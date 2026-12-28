import mongoose from "mongoose";
import logger from "../../config/logger.js";
import { withOptionalTransaction } from "../../utils/tx.js";
import { newOrderNumber } from "../../utils/ids.js";
import Cart from "../cart/cart.model.js";
import { recordCouponUsage } from "../coupon/coupon.service.js";
import { countSales, moveOrderStock } from "../product/stock.js";
import Order from "./order.model.js";
import Checkout from "./checkout.model.js";

/**
 * Storage side of an unpaid online checkout (see checkout.model.js for what
 * one is). Talking to Razorpay, and telling the customer, is
 * payment.service.js's job.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
// Longer than any late bank confirmation; short enough to stay small.
const KEEP_MS = 30 * DAY_MS;

export const lineKey = (productId, variantId) => `${productId}|${variantId ?? ""}`;

/**
 * Save an unpaid checkout and set its stock aside. `draft` is the validated,
 * unsaved Order it will become.
 */
export const openCheckout = async (draft, { coupon = null, session = null } = {}) => {
  const order = draft.toObject();
  await moveOrderStock(order.items, -1, { session });
  const [checkout] = await Checkout.create(
    [{ _id: draft._id, userId: draft.userId, razorpayOrderId: order.payment.razorpayOrderId, order, coupon }],
    { session },
  );
  return checkout;
};

/**
 * An unpaid checkout seen as the order it would become, for the screens and
 * checks that expect one: "pending_payment" while it can be paid, "cancelled"
 * after it was given up. Never saved.
 */
export const checkoutAsOrder = (checkout) => {
  const released = checkout.status === "released";
  const paymentStatus = released ? "cancelled" : checkout.paymentFailed ? "failed" : "pending";
  return new Order({
    ...checkout.order,
    status: released ? "cancelled" : "pending_payment",
    payment: { ...checkout.order.payment, status: paymentStatus },
  });
};

/** The customer's own unpaid checkout `id` as an order view, or null. */
export const findUnpaidOrder = async (userId, id) => {
  const checkout = await Checkout.findOne({ _id: id, userId }).lean();
  return checkout && checkout.status !== "completed" ? checkoutAsOrder(checkout) : null;
};

/** What this customer's open checkouts have set aside: lineKey → quantity. */
export const heldByCheckout = async (userId) => {
  const held = new Map();
  if (!userId) return held;
  const open = await Checkout.find({ userId, status: "open" }).select("order.items").lean();
  for (const c of open) {
    for (const i of c.order?.items ?? []) {
      const key = lineKey(i.productId, i.variantId);
      held.set(key, (held.get(key) ?? 0) + i.qty);
    }
  }
  return held;
};

/**
 * Give up an open checkout and put its stock back. Returns true when this call
 * did it; false when it was already released, or paid in the meantime.
 */
export const releaseCheckout = async (id, reason = "Payment not completed") =>
  withOptionalTransaction(async (session) => {
    const now = new Date();
    const released = await Checkout.findOneAndUpdate(
      { _id: id, status: "open" },
      {
        $set: {
          status: "released",
          releasedAt: now,
          releaseReason: reason,
          purgeAt: new Date(now.getTime() + KEEP_MS),
        },
      },
      { new: true, session },
    );
    if (!released) return false;
    await moveOrderStock(released.order.items, +1, { session });
    return true;
  });

/** Take what was just paid for out of the cart; anything added since stays. */
const takeOutOfCart = async (order, session) => {
  const cart = await Cart.findOne({ userId: order.userId }).session(session);
  if (!cart) return;
  for (const item of order.items) {
    const line = cart.items.find((i) => lineKey(i.productId, i.variantId) === lineKey(item.productId, item.variantId));
    if (!line) continue;
    if (line.qty > item.qty) line.qty -= item.qty;
    else cart.items.pull(line._id);
  }
  if (!cart.items.length || cart.appliedCouponCode === order.couponCode) cart.appliedCouponCode = null;
  await cart.save({ session });
};

const isDuplicate = (err, field) => err?.code === 11000 && Boolean(err.keyPattern?.[field]);

/**
 * The payment is in: turn the checkout into a real, paid order.
 *
 * Razorpay's webhook and the app's own confirmation usually arrive together.
 * The order's `_id` is fixed in advance, so only one of them can create it;
 * the other gets `created: false` and the same order.
 */
export const completeCheckout = async (checkout, { razorpayPaymentId, razorpaySignature = null, paidAt }) => {
  const create = (orderNumber) =>
    withOptionalTransaction(async (session) => {
      const existing = await Order.findById(checkout._id).session(session);
      if (existing) return { order: existing, created: false };

      const now = new Date();
      const [order] = await Order.create(
        [
          {
            ...checkout.order,
            orderNumber,
            status: "placed",
            // The order is placed now, when it was paid, not when the payment
            // page was opened.
            placedAt: now,
            timeline: checkout.order.timeline.map((t) => (t.code === "placed" ? { ...t, at: now, done: true } : t)),
            payment: {
              ...checkout.order.payment,
              status: "paid",
              razorpayPaymentId,
              razorpaySignature,
              paidAt: paidAt ?? now,
            },
          },
        ],
        { session },
      );

      const done = {
        $set: { status: "completed", completedAt: now, purgeAt: new Date(now.getTime() + KEEP_MS) },
      };
      const wasOpen = await Checkout.findOneAndUpdate({ _id: checkout._id, status: "open" }, done, { new: true, session });
      if (!wasOpen) {
        // Given up earlier, so its stock went back on the shelf; the customer
        // was charged after all and the items are theirs.
        const late = await Checkout.findOneAndUpdate({ _id: checkout._id, status: "released" }, done, {
          new: true,
          session,
        });
        if (late) {
          logger.warn({ orderId: order._id }, "Payment arrived after its checkout was given up; placing the order.");
          await moveOrderStock(order.items, -1, { session });
        }
      }
      await countSales(order.items, { session });
      if (checkout.coupon?.couponId) {
        const { couponId, code, discount } = checkout.coupon;
        await recordCouponUsage({ couponId, code, discount, userId: order.userId, orderId: order._id }, { session });
      }
      await takeOutOfCart(order, session);
      return { order, created: true };
    });

  let orderNumber = checkout.order.orderNumber;
  for (let attempt = 1; ; attempt += 1) {
    try {
      // eslint-disable-next-line no-await-in-loop
      return await create(orderNumber);
    } catch (err) {
      if (isDuplicate(err, "_id")) {
        // eslint-disable-next-line no-await-in-loop
        return { order: await Order.findById(checkout._id), created: false };
      }
      // Order numbers are random; another order took this one meanwhile. The
      // customer has paid, so pick a new number rather than fail.
      if (!isDuplicate(err, "orderNumber") || attempt >= 5) throw err;
      orderNumber = newOrderNumber();
    }
  }
};
