import mongoose from "mongoose";
import ApiError from "../../utils/ApiError.js";
import Order, { Refund } from "../order/order.model.js";
import Checkout from "../order/checkout.model.js";
import { itemKey } from "../product/variants.js";
import { checkoutAsOrder, completeCheckout, findUnpaidOrder, releaseCheckout } from "../order/checkout.service.js";
import Cart from "../cart/cart.model.js";
import { moveOrderStock } from "../product/stock.js";
import {
  verifySignature,
  gatewayFor,
  ensureCaptured,
  findPaidPayment,
  isUnknownToGateway,
} from "../../services/razorpay.service.js";
import logger from "../../config/logger.js";
import { sendOrderConfirmationEmail } from "../order/orderEmail.js";
import { autoShip } from "../order/shipping.service.js";
import { enqueue } from "../notification/notification.service.js";
import { releaseCouponUsage } from "../coupon/coupon.service.js";
import { inr } from "../order/refundView.js";

const advanceTimeline = (order, code, label) => {
  const entry = order.timeline.find((t) => t.code === code);
  if (entry) {
    entry.at = new Date();
    entry.done = true;
    entry.upcoming = false;
    entry.active = false;
  } else {
    order.timeline.push({ code, label, at: new Date(), done: true });
  }
};

/**
 * Put an unpaid order's items back on the shelf. Only for orders placed before
 * unpaid checkouts were kept apart from orders (see markExistingOrderPaid).
 */
export const restockOrder = (order) => moveOrderStock(order.items, +1, { withSales: true });

/**
 * Record a captured online payment. The single place an online order comes into
 * being, shared by the app's verify call, the Razorpay `payment.captured`
 * webhook and the reconciliation jobs.
 *
 * Several of them usually report the same payment, seconds apart, in any
 * order. Exactly one creates the order; only that one sends the confirmation
 * email, the push and the shipment booking, so the customer never gets two
 * "order confirmed" messages. Returns the order and whether this call was the
 * one that recorded the payment.
 */
export const markOrderPaid = async ({ razorpayOrderId, razorpayPaymentId, razorpaySignature = null, paidAt }) => {
  const payment = { razorpayOrderId, razorpayPaymentId, razorpaySignature, paidAt };
  const checkout = await Checkout.findOne({ razorpayOrderId }).lean();
  if (!checkout) return markExistingOrderPaid(payment);

  const { order, created } = await completeCheckout(checkout, payment);
  if (!created) return { order, marked: false };
  await confirmCapture(order);
  announcePaidOrder(order);
  return { order, marked: true };
};

/**
 * The same for an order that already exists unpaid. Until December 2026 the
 * order itself was created before the payment; any still waiting when the new
 * version went live are settled here.
 */
const markExistingOrderPaid = async ({ razorpayOrderId, razorpayPaymentId, razorpaySignature, paidAt }) => {
  const order = await Order.findOneAndUpdate(
    {
      "payment.razorpayOrderId": razorpayOrderId,
      "payment.status": mongoose.trusted({ $nin: ["paid", "refunded"] }),
    },
    {
      $set: {
        "payment.status": "paid",
        "payment.razorpayPaymentId": razorpayPaymentId,
        ...(razorpaySignature ? { "payment.razorpaySignature": razorpaySignature } : {}),
        "payment.paidAt": paidAt ?? new Date(),
      },
    },
    { new: true },
  );

  if (!order) {
    return { order: await Order.findOne({ "payment.razorpayOrderId": razorpayOrderId }), marked: false };
  }

  await confirmCapture(order);

  // A payment captured after the 30-minute expiry job cancelled the order still
  // has to be honoured — the customer was charged. Revive it rather than
  // leaving a paid order cancelled; the admin sees it as a normal new order.
  if (order.status === "pending_payment" || order.status === "cancelled") {
    if (order.status === "cancelled") {
      logger.warn({ orderId: order._id }, "Payment captured for an order already expired; reviving it.");
      // The expiry put the stock back; take it out again for the revived order.
      await moveOrderStock(order.items, -1, { withSales: true });
      order.cancelReason = null;
    }
    order.status = "placed";
  }
  advanceTimeline(order, "placed", "Order Placed");
  await order.save();
  announcePaidOrder(order);
  return { order, marked: true };
};

/**
 * Capture the payment if the account left it at `authorized` (refunds need a
 * captured payment), and record what the customer actually paid with, so the
 * admin can show "Card" or "UPI" instead of guessing. Best effort and after
 * the fact: the order is already paid and must not be held up by either.
 */
const confirmCapture = async (order) => {
  if (!order.payment.razorpayPaymentId) return;
  const gatewayMethod = (await ensureCaptured(order.payment.razorpayPaymentId, gatewayFor(order)))?.method;
  if (!gatewayMethod || order.payment.gatewayMethod) return;
  order.payment.gatewayMethod = gatewayMethod;
  await Order.updateOne({ _id: order._id }, { $set: { "payment.gatewayMethod": gatewayMethod } });
};

/** Email, push and shipment booking for an order that has just been paid. */
const announcePaidOrder = (order) => {
  sendOrderConfirmationEmail(order).catch(() => {});
  autoShip(order, "placed").catch(() => {});
  enqueue({
    userId: order.userId,
    type: "payment_success",
    // The one "order placed" message for an online order: it is sent only
    // once the money is actually in, so it can say so plainly.
    title: `Order #${order.orderNumber} placed`,
    body: `Payment of ${inr(order.total)} received for order #${order.orderNumber}. Thank you for shopping with Carnet MMM — we'll let you know once your order is confirmed.`,
    payload: { orderId: order._id, orderNumber: order.orderNumber, amount: order.total },
    deepLink: `/order/${order._id}`,
    iconKey: "check",
    tintKey: "success",
  }).catch(() => {});
};

/**
 * Ask Razorpay whether an unpaid-looking online order was in fact paid, and if
 * so mark it paid. The safety net for the app dying between "payment
 * succeeded" and its verify call while the webhook is missing or late —
 * without it that customer would have paid and have no order.
 *
 * Takes an order, or an unpaid checkout seen as one (checkoutAsOrder).
 *
 * Returns "paid" (it was, and is now marked so), "unpaid" (Razorpay has no
 * payment for it), or "unknown" (Razorpay could not be asked; do not cancel).
 */
export const reconcileWithGateway = async (order) => {
  const razorpayOrderId = order?.payment?.razorpayOrderId;
  if (order?.payment?.method !== "online" || !razorpayOrderId) return "unpaid";
  let paid;
  try {
    paid = await findPaidPayment(razorpayOrderId, gatewayFor(order));
  } catch (err) {
    if (isUnknownToGateway(err)) return "unpaid";
    logger.warn({ err, orderId: order._id }, "Could not check the payment with Razorpay");
    return "unknown";
  }
  if (!paid) return "unpaid";
  logger.warn(
    { orderId: order._id, paymentId: paid.id },
    "Found a payment Razorpay took but the app never confirmed; marking the order paid.",
  );
  await markOrderPaid({
    razorpayOrderId,
    razorpayPaymentId: paid.id,
    paidAt: paid.created_at ? new Date(paid.created_at * 1000) : new Date(),
  });
  return "paid";
};

/**
 * Clear away the payment pages this customer opened earlier and left, before
 * they check out again. Returns the order if one of them was paid after all
 * (it is placed now), else null.
 */
export const settleOpenCheckouts = async (userId) => {
  const open = await Checkout.find({ userId, status: "open" }).lean();
  let paidOrder = null;
  for (const checkout of open) {
    // eslint-disable-next-line no-await-in-loop
    if ((await reconcileWithGateway(checkoutAsOrder(checkout))) === "paid") {
      // eslint-disable-next-line no-await-in-loop
      paidOrder = await Order.findById(checkout._id).lean();
    } else {
      // Also when Razorpay can't be asked: a payment it reports later still
      // becomes an order, exactly as after a cancellation.
      // eslint-disable-next-line no-await-in-loop
      await releaseCheckout(checkout._id, "Customer started a new checkout");
    }
  }
  return paidOrder;
};

export const verifyPayment = async (userId, body) => {
  const order = (await Order.findOne({ _id: body.orderId, userId })) ?? (await findUnpaidOrder(userId, body.orderId));
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  if (order.payment.razorpayOrderId !== body.razorpayOrderId) {
    throw ApiError.badRequest("INVALID_ORDER", "Razorpay order mismatch");
  }

  const ok = verifySignature({
    orderId: body.razorpayOrderId,
    paymentId: body.razorpayPaymentId,
    signature: body.razorpaySignature,
    gateway: gatewayFor(order),
  });
  if (!ok) throw ApiError.badRequest("INVALID_SIGNATURE", "Payment signature invalid");

  // Idempotent: when the webhook got here first the order is already paid, and
  // the app must still land on its confirmation screen, not an error.
  const { order: paid } = await markOrderPaid({
    razorpayOrderId: body.razorpayOrderId,
    razorpayPaymentId: body.razorpayPaymentId,
    razorpaySignature: body.razorpaySignature,
  });

  return {
    order: {
      id: paid._id,
      status: paid.status,
      payment: { status: paid.payment.status, paidAt: paid.payment.paidAt },
    },
  };
};

export const confirmCod = async (userId, { orderId, agreed }) => {
  if (!agreed) throw ApiError.badRequest("AGREEMENT_REQUIRED", "Customer must confirm COD terms");
  const order = await Order.findOne({ _id: orderId, userId });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  if (order.payment.method !== "cod") throw ApiError.conflict("NOT_COD", "Order is not COD");
  if (order.status === "pending_payment") order.status = "placed";
  await order.save();
  return { order: { id: order._id, status: order.status } };
};


/**
 * Put an abandoned order's lines back into the customer's cart. Only for the
 * orders cancelExistingOrder handles, whose cart was emptied when they were
 * placed.
 */
const restoreCart = async (order) => {
  const cart = await Cart.findOneAndUpdate(
    { userId: order.userId },
    { $setOnInsert: { userId: order.userId } },
    { new: true, upsert: true },
  );
  for (const it of order.items ?? []) {
    const existing = cart.items.find((i) => itemKey(i) === itemKey(it));
    if (existing) existing.qty = Math.max(existing.qty, it.qty);
    else cart.items.push({ productId: it.productId, variantId: it.variantId ?? null, qty: it.qty, texts: it.texts });
  }
  // Re-validated on the next cart read, and dropped with a notice if it no
  // longer applies.
  if (order.couponCode && !cart.appliedCouponCode) cart.appliedCouponCode = order.couponCode;
  await cart.save();
};

/**
 * The customer abandoned an online payment (closed the Razorpay sheet and left
 * checkout). There is no order to cancel and the cart was never touched, so
 * all this does is put the stock back on the shelf.
 *
 * The reply keeps the shape it had when an order did exist: app versions
 * already on phones read `order.paymentStatus` and then reload the cart.
 */
export const cancelPayment = async (userId, { orderId, reason }) => {
  const checkout = await Checkout.findOne({ _id: orderId, userId }).lean();
  if (!checkout) return cancelExistingOrder(userId, { orderId, reason });

  // The sheet can report "cancelled" for a payment that actually went through
  // (app killed mid-redirect, UPI app returning late), so ask Razorpay first.
  // If it cannot be reached, give the checkout up anyway: a payment reported
  // later still becomes an order.
  if (checkout.status !== "completed") await reconcileWithGateway(checkoutAsOrder(checkout));
  const released = await releaseCheckout(orderId, reason);
  const paid = released ? null : await Order.findOne({ _id: orderId, userId }).lean();
  if (paid) return { order: { id: paid._id, status: paid.status, paymentStatus: paid.payment?.status }, restored: false };
  return { order: { id: orderId, status: "cancelled", paymentStatus: "cancelled" }, restored: true };
};

/**
 * The same for an unpaid order from before checkouts were kept apart (see
 * markExistingOrderPaid). Cancels it, restocks it, returns the coupon, and
 * restores the cart. Only ever touches an order that is still unpaid.
 */
const cancelExistingOrder = async (userId, { orderId, reason }) => {
  // The sheet can report "cancelled" for a payment that actually went through
  // (app killed mid-redirect, UPI app returning late). Check before cancelling;
  // if Razorpay cannot be reached, cancel as before — a late payment.captured
  // webhook still revives the order.
  const unpaid = await Order.findOne({ _id: orderId, userId, status: "pending_payment" }).lean();
  if (unpaid && (await reconcileWithGateway(unpaid)) === "paid") {
    const paid = await Order.findById(orderId).lean();
    return { order: { id: paid._id, status: paid.status, paymentStatus: paid.payment?.status }, restored: false };
  }

  const order = await Order.findOneAndUpdate(
    {
      _id: orderId,
      userId,
      status: "pending_payment",
      "payment.status": mongoose.trusted({ $in: ["pending", "failed"] }),
    },
    {
      $set: {
        status: "cancelled",
        "payment.status": "cancelled",
        cancelReason: reason ?? "Payment not completed",
      },
      $push: {
        timeline: { code: "cancelled", label: "Cancelled — payment not completed", at: new Date(), done: true },
      },
    },
    { new: true },
  );

  if (!order) {
    const existing = await Order.findOne({ _id: orderId, userId }).lean();
    if (!existing) throw ApiError.notFound("ORDER_NOT_FOUND");
    // Already paid (webhook won the race) or already cancelled: report the
    // state instead of failing, so the app can route accordingly.
    return { order: { id: existing._id, status: existing.status, paymentStatus: existing.payment?.status }, restored: false };
  }

  await restockOrder(order);
  await releaseCouponUsage(order._id);
  await restoreCart(order).catch((err) => logger.warn({ err, orderId: order._id }, "Cart restore failed"));

  return { order: { id: order._id, status: order.status, paymentStatus: order.payment.status }, restored: true };
};

export const getRefundStatus = async (userId, paymentId) => {
  const refund = await Refund.findOne({ paymentId }).lean();
  const order = await Order.findOne({ "payment._id": paymentId, userId }).lean();
  if (!order) throw ApiError.notFound("PAYMENT_NOT_FOUND");
  if (!refund) return { status: "none", amount: 0, expectedBy: null };
  return {
    status: refund.status,
    amount: refund.amount,
    expectedBy: refund.expectedBy,
  };
};
