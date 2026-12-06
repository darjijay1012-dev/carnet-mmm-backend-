import logger from "../../config/logger.js";
import {
  orderCancelled,
  orderDelivered,
  orderOutForDelivery,
  orderShipped,
  refundProcessed,
} from "../../services/emailTemplates.js";
import { sendMail } from "../../services/mail.service.js";
import { gstSummarySafe } from "./tax.summary.js";
import User from "../user/user.model.js";
import Notification from "../notification/notification.model.js";
import { enqueue } from "../notification/notification.service.js";
import { REFUND_LABELS, inr, refundBankReference } from "./refundView.js";

/**
 * Transactional customer notifications for order and return status changes.
 *
 * Every path that moves an order — admin order page, bulk update, delivery
 * board, courier webhook, return desk — calls into this module, so the
 * customer gets exactly one message per transition regardless of which screen
 * the admin used.
 *
 * These are service messages, not marketing: they skip pushPolicy (quiet hours,
 * daily cap) and honour only the customer's own "Order updates" switch. The
 * in-app feed entry is always written so the bell stays a complete history.
 *
 * Copy rules: say what happened, with the order number and the amount where it
 * matters; never claim more than we know. In particular a Razorpay refund that
 * is "processed" has been SENT to the bank — it reaches the customer in 5–7
 * working days — so no message ever says the money was received or credited.
 *
 * Never throws. A notification failure must not undo a status change the admin
 * has already committed.
 */

// Deep links must match routes in carnet_mmm_app/lib/core/router/app_router.dart.
// `/order/:id` resolves by the internal `_id`, not the human order number.
const orderLink = (order) => `/order/${order._id}`;
const trackLink = (order) => `/order/track?orderId=${order._id}`;

const wasPaidOnline = (o) =>
  o.payment?.method === "online" && ["paid", "refunded"].includes(o.payment?.status);

const ORDER_MESSAGES = {
  // COD orders only: an online order announces itself with "payment received"
  // (payment.service markOrderPaid) once the money is in.
  placed: {
    type: "order_placed",
    title: (o) => `Order #${o.orderNumber} placed`,
    body: (o) =>
      `Thank you for shopping with Carnet MMM. Please keep ${inr(o.total)} ready to pay in cash on delivery. We'll let you know once your order is confirmed.`,
    iconKey: "check",
    tintKey: "success",
    link: orderLink,
  },
  confirmed: {
    type: "order_confirmed",
    title: (o) => `Order #${o.orderNumber} confirmed`,
    body: () => "Good news! Your order has been confirmed and is being prepared. We'll update you when it's packed.",
    iconKey: "check",
    tintKey: "success",
    link: orderLink,
  },
  packed: {
    type: "order_packed",
    title: (o) => `Order #${o.orderNumber} packed`,
    body: () => "Your order is packed and will be handed over to our delivery partner soon.",
    iconKey: "box",
    tintKey: "primary",
    link: orderLink,
  },
  dispatched: {
    type: "order_dispatched",
    title: (o) => `Order #${o.orderNumber} shipped`,
    body: (o) =>
      o.awb
        ? `Your order is on its way. Tracking number: ${o.awb}. Tap to track your parcel.`
        : "Your order is on its way. Tap to track your parcel.",
    iconKey: "truck",
    tintKey: "primary",
    link: trackLink,
  },
  out_for_delivery: {
    type: "order_out_for_delivery",
    title: (o) => `Order #${o.orderNumber} out for delivery`,
    body: (o) =>
      o.payment?.method === "cod"
        ? `Your order will be delivered today. Please keep ${inr(o.total)} ready for Cash on Delivery.`
        : "Your order will be delivered today. Please keep your phone reachable.",
    iconKey: "truck",
    tintKey: "accent",
    link: trackLink,
  },
  delivered: {
    type: "order_delivered",
    title: (o) => `Order #${o.orderNumber} delivered`,
    body: () =>
      "Your order has been delivered. Not happy with something? You can request a return within 7 days from the order page.",
    iconKey: "check",
    tintKey: "success",
    link: orderLink,
  },
  cancelled: {
    type: "order_cancelled",
    title: (o) => `Order #${o.orderNumber} cancelled`,
    body: (o) =>
      wasPaidOnline(o)
        ? `Your order has been cancelled. A refund of ${inr(o.total)} has been initiated to your original payment method — we'll keep you updated on its progress.`
        : "Your order has been cancelled. No payment is due for this order.",
    iconKey: "close",
    tintKey: "error",
    link: orderLink,
  },
};

/** Refund copy for a return or cancellation refund. `extra` carries amount/method/bankReference. */
const refundAmount = (extra) => (extra?.amount ? `${inr(extra.amount)} ` : "");
const refundRef = (extra) => (extra?.bankReference ? ` Bank reference: ${extra.bankReference}.` : "");

const processedBody = (extra) =>
  extra?.method === "manual"
    ? `Your refund of ${refundAmount(extra)}has been sent to your bank account.${refundRef(extra)} It may take up to 3 working days to reflect.`
    : `Your refund of ${refundAmount(extra)}has been processed by Razorpay and will reach your bank in 5–7 working days.${refundRef(extra)}`;

const RETURN_MESSAGES = {
  requested: {
    type: "return_requested",
    title: (o) => `Return requested for #${o.orderNumber}`,
    body: () => "We've received your return request and will review it within 24–48 hours.",
    iconKey: "return",
    tintKey: "primary",
  },
  approved: {
    type: "return_approved",
    title: (o) => `Return approved for #${o.orderNumber}`,
    body: () => "Your return request is approved. We'll arrange a pickup and share the details with you shortly.",
    iconKey: "check",
    tintKey: "success",
  },
  // Not a status: sent when the pickup AWB is booked or entered.
  pickup_scheduled: {
    type: "return_pickup_scheduled",
    title: (o) => `Pickup scheduled for your return #${o.orderNumber}`,
    body: (_o, r) =>
      r?.pickup?.awb
        ? `${r.pickup.courierName || "Our courier partner"} will collect the items. Tracking ID: ${r.pickup.awb}.`
        : "Our courier partner will collect the items shortly.",
    iconKey: "truck",
    tintKey: "accent",
  },
  picked: {
    type: "return_picked",
    title: (o) => `Return picked up for #${o.orderNumber}`,
    body: () => "Our courier partner has collected your items. We'll initiate your refund once they reach us and pass a quick check.",
    iconKey: "truck",
    tintKey: "primary",
  },
  item_received: {
    type: "return_received",
    title: (o) => `We've received your return for #${o.orderNumber}`,
    body: () => "Your items have reached us. We're checking them and will initiate your refund shortly.",
    iconKey: "check",
    tintKey: "success",
  },
  rejected: {
    type: "return_rejected",
    title: (o) => `Return request for #${o.orderNumber} declined`,
    body: (_o, r) =>
      r?.notes ? `Reason: ${r.notes}` : "Your return request could not be approved. Contact support for help.",
    iconKey: "close",
    tintKey: "error",
  },
  received: {
    type: "refund_initiated",
    title: (o) => `Refund initiated for #${o.orderNumber}`,
    body: (_o, _r, extra) =>
      `A refund of ${extra?.amount ? inr(extra.amount) : "your amount"} has been initiated to your original payment method. We'll notify you as soon as Razorpay processes it.`,
    iconKey: "wallet",
    tintKey: "primary",
  },
  refunded: {
    type: "refund_processed",
    title: (o) => `Refund processed for #${o.orderNumber}`,
    body: (_o, _r, extra) => processedBody(extra),
    iconKey: "wallet",
    tintKey: "success",
  },
};

/** Refund updates that are not tied to a return (cancellation refunds, and failures of any refund). */
const REFUND_MESSAGES = {
  processed: {
    type: "refund_processed",
    title: (o) => `Refund processed for #${o.orderNumber}`,
    body: (extra) => processedBody(extra),
    iconKey: "wallet",
    tintKey: "success",
  },
  failed: {
    type: "refund_delayed",
    title: (o) => `${REFUND_LABELS.failed.split(" — ")[0]} for #${o.orderNumber}`,
    body: (extra) =>
      `Your refund of ${refundAmount(extra)}is taking longer than expected — our team is on it and will update you shortly. No action is needed from you.`,
    iconKey: "wallet",
    tintKey: "warning",
  },
};

const wantsOrderUpdates = async (userId) => {
  const user = await User.findById(userId).select("notificationPreferences").lean();
  return user?.notificationPreferences?.orderUpdates !== false;
};

const deliver = async (userId, msg, payload) => {
  // The feed entry is written either way; the preference only gates the push.
  // enqueue() writes the row and pushes, so an opted-out user gets the row only.
  if (await wantsOrderUpdates(userId)) {
    await enqueue({ userId, ...msg, payload });
    return;
  }
  await Notification.create({ userId, ...msg, payload: payload ?? {} });
};

/**
 * Status emails, sent alongside the push.
 *
 * Strictly best-effort and fire-and-forget: a mail transport being slow or
 * down must never hold up or fail a status change the admin just made. The
 * push is the primary channel; this is the one the customer can find later.
 */
const ORDER_STATUS_EMAILS = {
  dispatched: orderShipped,
  out_for_delivery: orderOutForDelivery,
  delivered: orderDelivered,
  cancelled: orderCancelled,
};

const emailOrderStatus = async (order) => {
  const build = ORDER_STATUS_EMAILS[order.status];
  if (!build) return;
  const user = await User.findById(order.userId).select("email name").lean();
  if (!user?.email) return;

  const tax = await gstSummarySafe(order.toObject ? order.toObject() : order);
  await sendMail({
    to: user.email,
    ...build({
      name: (order.address?.name || user.name || "").split(" ")[0],
      orderNumber: order.orderNumber,
      items: order.items ?? [],
      subtotal: order.subtotal,
      delivery: order.delivery,
      discount: order.discount,
      couponCode: order.couponCode,
      gst: tax.amount || undefined,
      gstRate: tax.rate ?? undefined,
      total: order.total,
      trackingUrl: order.trackingUrl ?? null,
      reason: order.cancelReason ?? null,
      // Paid online, so the cancellation refunds it — including an instant
      // refund that has already flipped the payment to "refunded".
      refundExpected: wasPaidOnline(order),
    }),
  });
};

const emailRefund = async (order, extra) => {
  const user = await User.findById(order.userId).select("email name").lean();
  if (!user?.email) return;
  await sendMail({
    to: user.email,
    ...refundProcessed({
      name: (order.address?.name || user.name || "").split(" ")[0],
      orderNumber: order.orderNumber,
      amount: extra.amount ?? order.total,
      manual: extra.method === "manual" || order.payment?.method === "cod",
      bankReference: extra.bankReference ?? null,
    }),
  });
};

/**
 * Notify the customer that their order moved to `order.status`.
 *
 * @param {object} order           Order document (after the change is saved).
 * @param {object} [opts]
 * @param {string} [opts.previousStatus]  Skips the message when unchanged, so
 *                                        re-saving the same status is silent.
 */
export const notifyOrderStatus = async (order, { previousStatus } = {}) => {
  try {
    if (!order?.userId) return;
    if (previousStatus && previousStatus === order.status) return;
    const spec = ORDER_MESSAGES[order.status];
    if (!spec) return;
    await deliver(
      order.userId,
      {
        type: spec.type,
        title: spec.title(order),
        body: spec.body(order),
        deepLink: spec.link(order),
        iconKey: spec.iconKey,
        tintKey: spec.tintKey,
      },
      { orderId: order._id, orderNumber: order.orderNumber, status: order.status },
    );
    emailOrderStatus(order).catch((err) =>
      logger.error(
        { err, orderId: order._id, status: order.status },
        "order status email failed",
      ),
    );
  } catch (err) {
    logger.error({ err, orderId: order?._id, status: order?.status }, "order status notification failed");
  }
};

/**
 * "Order placed" for a Cash on Delivery order (the confirmation email is sent
 * separately by orderEmail.js). Online orders are announced by the payment.
 */
export const notifyOrderPlaced = async (order) => {
  try {
    if (!order?.userId || order.payment?.method !== "cod") return;
    const spec = ORDER_MESSAGES.placed;
    await deliver(
      order.userId,
      {
        type: spec.type,
        title: spec.title(order),
        body: spec.body(order),
        deepLink: spec.link(order),
        iconKey: spec.iconKey,
        tintKey: spec.tintKey,
      },
      { orderId: order._id, orderNumber: order.orderNumber, status: order.status },
    );
  } catch (err) {
    logger.error({ err, orderId: order?._id }, "order placed notification failed");
  }
};

/**
 * Notify the customer about a return/refund transition.
 *
 * @param {object} ret     Return document (status already updated).
 * @param {object} order   The order the return belongs to.
 * @param {object} [extra] `{ amount, method, bankReference }` for refund messages.
 */
export const notifyReturnStatus = async (ret, order, extra = {}) => {
  try {
    if (!ret?.userId || !order) return;
    const spec = RETURN_MESSAGES[extra.event ?? ret.status];
    if (!spec) return;
    await deliver(
      ret.userId,
      {
        type: spec.type,
        title: spec.title(order, ret, extra),
        body: spec.body(order, ret, extra),
        deepLink: orderLink(order),
        iconKey: spec.iconKey,
        tintKey: spec.tintKey,
      },
      { orderId: order._id, returnId: ret._id, status: ret.status, ...extra },
    );
    if ((extra.event ?? ret.status) === "refunded") {
      emailRefund(order, extra).catch((err) =>
        logger.error({ err, returnId: ret._id }, "refund email failed"),
      );
    }
  } catch (err) {
    logger.error({ err, returnId: ret?._id, status: ret?.status }, "return status notification failed");
  }
};

/**
 * A refund outside the return flow changed state: a cancellation refund that
 * Razorpay has processed, or any refund Razorpay rejected ("Refund delayed —
 * our team is on it"; the admin is alerted separately).
 *
 * @param {object} order
 * @param {object} refund  Refund document.
 * @param {"processed"|"failed"} event
 */
export const notifyRefundUpdate = async (order, refund, event) => {
  try {
    if (!order?.userId || !refund) return;
    const spec = REFUND_MESSAGES[event];
    if (!spec) return;
    const extra = { amount: refund.amount, method: refund.method, bankReference: refundBankReference(refund) };
    await deliver(
      order.userId,
      {
        type: spec.type,
        title: spec.title(order),
        body: spec.body(extra),
        deepLink: orderLink(order),
        iconKey: spec.iconKey,
        tintKey: spec.tintKey,
      },
      { orderId: order._id, refundId: refund._id, refundStatus: event, ...extra },
    );
    if (event === "processed") {
      emailRefund(order, extra).catch((err) => logger.error({ err, refundId: refund._id }, "refund email failed"));
    }
  } catch (err) {
    logger.error({ err, refundId: refund?._id, event }, "refund notification failed");
  }
};

export default { notifyOrderStatus, notifyOrderPlaced, notifyReturnStatus, notifyRefundUpdate };
