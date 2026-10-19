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
 * Never throws. A notification failure must not undo a status change the admin
 * has already committed.
 */

// Deep links must match routes in carnet_mmm_app/lib/core/router/app_router.dart.
// `/order/:id` resolves by the internal `_id`, not the human order number.
const orderLink = (order) => `/order/${order._id}`;
const trackLink = (order) => `/order/track?orderId=${order._id}`;

const ORDER_MESSAGES = {
  confirmed: {
    type: "order_confirmed",
    title: (o) => `Order #${o.orderNumber} confirmed`,
    body: () => "Your order is confirmed and will be packed shortly.",
    iconKey: "check",
    tintKey: "success",
    link: orderLink,
  },
  packed: {
    type: "order_packed",
    title: (o) => `Order #${o.orderNumber} packed`,
    body: () => "Your items are packed and waiting for the courier.",
    iconKey: "box",
    tintKey: "primary",
    link: orderLink,
  },
  dispatched: {
    type: "order_dispatched",
    title: (o) => `Order #${o.orderNumber} shipped`,
    body: (o) =>
      o.awb
        ? `Your order is on its way. Tracking number: ${o.awb}.`
        : "Your order is on its way.",
    iconKey: "truck",
    tintKey: "primary",
    link: trackLink,
  },
  out_for_delivery: {
    type: "order_out_for_delivery",
    title: (o) => `Order #${o.orderNumber} out for delivery`,
    body: (o) =>
      o.payment?.method === "cod"
        ? `Arriving today. Please keep ₹${o.total} ready for Cash on Delivery.`
        : "Arriving today. Please keep your phone handy.",
    iconKey: "truck",
    tintKey: "accent",
    link: trackLink,
  },
  delivered: {
    type: "order_delivered",
    title: (o) => `Order #${o.orderNumber} delivered`,
    body: () => "Your order has been delivered. Something not right? You can request a return within 7 days.",
    iconKey: "check",
    tintKey: "success",
    link: orderLink,
  },
  cancelled: {
    type: "order_cancelled",
    title: (o) => `Order #${o.orderNumber} cancelled`,
    body: (o) =>
      o.payment?.status === "paid" || o.payment?.status === "refunded"
        ? "Your order was cancelled. Any amount paid online will be refunded to the original payment method."
        : "Your order was cancelled.",
    iconKey: "close",
    tintKey: "error",
    link: orderLink,
  },
};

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
    body: () => "Your return is approved. Our courier partner will collect the items shortly.",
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
    body: () => "The courier has collected your items. We'll start your refund once they reach us.",
    iconKey: "truck",
    tintKey: "primary",
  },
  item_received: {
    type: "return_received",
    title: (o) => `We've received your return for #${o.orderNumber}`,
    body: () => "Your items reached us. We're checking them and will start your refund shortly.",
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
      extra?.amount
        ? `A refund of ₹${extra.amount} has been initiated. It usually reaches you in 5–7 working days.`
        : "Your refund has been initiated. It usually reaches you in 5–7 working days.",
    iconKey: "wallet",
    tintKey: "success",
  },
  refunded: {
    type: "refund_processed",
    title: (o) => `Refund completed for #${o.orderNumber}`,
    body: (o, _r, extra) =>
      `${extra?.amount ? `₹${extra.amount} has been refunded` : "Your refund has been processed"}${
        o.payment?.method === "online" ? " to your original payment method" : ""
      }. Thank you for shopping with Carnet.`,
    iconKey: "wallet",
    tintKey: "success",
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
 * Notify the customer that their order moved to `order.status`.
 *
 * @param {object} order           Order document (after the change is saved).
 * @param {object} [opts]
 * @param {string} [opts.previousStatus]  Skips the message when unchanged, so
 *                                        re-saving the same status is silent.
 */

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
      refundExpected: order.payment?.status === "paid",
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
      method: order.payment?.method === "cod" ? "your bank account" : null,
    }),
  });
};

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
 * Notify the customer about a return/refund transition.
 *
 * @param {object} ret     Return document (status already updated).
 * @param {object} order   The order the return belongs to.
 * @param {object} [extra] `{ amount }` for refund messages.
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

export default { notifyOrderStatus, notifyReturnStatus };
