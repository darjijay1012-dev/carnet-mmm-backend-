import mongoose from "mongoose";
import logger from "../../config/logger.js";
import ApiError from "../../utils/ApiError.js";
import { getStoreSettings } from "../admin/settings/storeSettings.js";
import { createAdminNotification } from "../admin/notifications/notifications.service.js";
import User from "../user/user.model.js";
import {
  assignAwb,
  cancelShiprocketOrder,
  createShipment,
  generateLabel,
  getCredentials,
  mapShiprocketStatus,
  schedulePickup,
  track,
} from "../../services/shiprocket.service.js";
import Order from "./order.model.js";
import { advanceTimeline } from "./timeline.util.js";
import { notifyOrderStatus } from "./orderNotify.js";

/**
 * Order ↔ Shiprocket binding. Everything the Shipping settings automate
 * lives here, so the payment, admin, courier-webhook and cron paths all behave
 * identically:
 *
 *   autoShip(order, event)   book the shipment when `autoCreateOn` says so
 *   shipOrder(order)         create → assign AWB → schedule pickup (idempotent)
 *   cancelShipment(order)    cancel on Shiprocket when the order is cancelled
 *   syncTracking()           pull courier status → order status + customer push
 *
 * Automatic paths never throw into the caller: a failure is recorded on the
 * order (`shipment.error`) and raised in the admin bell instead.
 */

const SHIPPABLE = ["placed", "confirmed", "packed"];
const TRACKED = ["confirmed", "packed", "dispatched", "out_for_delivery"];
const FORWARD = ["placed", "confirmed", "packed", "dispatched", "out_for_delivery", "delivered"];

const alertAdmin = (order, message) =>
  createAdminNotification({
    type: "order",
    title: `Shiprocket: action needed on #${order.orderNumber}`,
    message,
    link: `/orders/${order.orderNumber ?? order._id}`,
    severity: "warning",
    dedupeKey: `shiprocket-${order._id}-${message.slice(0, 40)}`,
    meta: { orderId: order._id },
  }).catch(() => {});

/**
 * Merge fields into `order.shipment`, creating it when it is still null.
 * A plain `$set: { "shipment.x": … }` fails on a null parent, which is the
 * state of every order until its first booking.
 */
export const setShipmentFields = (orderId, fields) =>
  Order.updateOne({ _id: orderId }, [
    { $set: { shipment: { $mergeObjects: [{ $ifNull: ["$shipment", {}] }, fields] } } },
  ]);

const customerEmail = async (order) =>
  (await User.findById(order.userId).select("email").lean())?.email ?? null;

/**
 * Create the shipment, then (per settings, or `force`) assign the courier/AWB
 * and schedule pickup. Safe to call repeatedly: each step is skipped once done.
 *
 * @param {import('mongoose').Document} order
 * @param {{ force?: boolean }} [opts]  `force` runs every step (manual button).
 * @returns the updated order document.
 */
export const shipOrder = async (order, { force = false } = {}) => {
  // Test Mode orders never reach a real courier; move them along by status.
  if (order.isTest) {
    throw ApiError.badRequest(
      "TEST_ORDER_NOT_SHIPPABLE",
      "This is a Test Mode order. It is never booked on Shiprocket — change its status by hand to test the flow.",
    );
  }
  const { shipping } = await getStoreSettings();
  order.shipment = order.shipment ?? {};

  if (!order.shipment.shipmentId) {
    const created = await createShipment(order.toObject ? order.toObject() : order, {
      customerEmail: await customerEmail(order),
    });
    order.shipment.provider = "shiprocket";
    order.shipment.shiprocketOrderId = created.shiprocketOrderId;
    order.shipment.shipmentId = created.shipmentId;
    order.shipment.createdAt = new Date();
    if (created.awb) order.awb = created.awb;
    if (created.courier) order.courier = created.courier;
    // Persist the booking before the next step: if courier assignment fails,
    // a retry must reuse this shipment rather than create a second one.
    order.markModified("shipment");
    await order.save();
  }

  if (!order.awb && order.shipment.shipmentId && (force || shipping.autoAssignAwb)) {
    const { awb, courier } = await assignAwb(order.shipment.shipmentId);
    order.awb = awb;
    order.courier = courier;
  }

  if (order.awb && !order.shipment.pickupScheduledAt && (force || shipping.autoSchedulePickup)) {
    const pickup = await schedulePickup(order.shipment.shipmentId);
    order.shipment.pickupScheduledAt = pickup.scheduledFor ? new Date(pickup.scheduledFor) : new Date();
  }

  order.shipment.error = null;
  order.markModified("shipment");
  await order.save();
  return order;
};

/**
 * Book the shipment if the Shipping settings say this event should.
 * `event`: "placed" (COD placed / online payment captured) | "confirmed".
 * Fire-and-forget safe — never throws.
 */
export const autoShip = async (order, event) => {
  try {
    if (order.isTest) return; // Test Mode orders are never shipped
    const { shipping } = await getStoreSettings();
    if (!shipping.shiprocketEnabled || shipping.autoCreateOn === "off") return;
    // "placed" stores also book on confirm if placement booking was missed.
    const wanted = shipping.autoCreateOn === "placed" ? ["placed", "confirmed"] : ["confirmed"];
    if (!wanted.includes(event)) return;
    if (!SHIPPABLE.includes(order.status)) return;
    if (order.payment?.method === "online" && order.payment?.status !== "paid") return;
    if (order.shipment?.shipmentId && order.awb) return;
    if (!(await getCredentials())) return;
    await shipOrder(order);
  } catch (err) {
    logger.error({ err: err.message, orderId: order?._id }, "auto shipment failed");
    await setShipmentFields(order._id, { error: err.message }).catch(() => {});
    await alertAdmin(order, err.message);
  }
};

/** Cancel on Shiprocket too, when enabled and the parcel hasn't left. */
export const cancelShipment = async (order) => {
  try {
    const { shipping } = await getStoreSettings();
    if (!shipping.cancelOnShiprocket || !order.shipment?.shiprocketOrderId || order.shipment?.cancelledAt) return;
    await cancelShiprocketOrder(order.shipment.shiprocketOrderId);
    await setShipmentFields(order._id, { cancelledAt: new Date(), error: null });
  } catch (err) {
    logger.error({ err: err.message, orderId: order?._id }, "Shiprocket cancel failed");
    await alertAdmin(order, `Order was cancelled here but not on Shiprocket: ${err.message}`);
  }
};

export const labelFor = async (order) => {
  if (!order.shipment?.shipmentId) throw new Error("Create the shipment first");
  if (!order.awb) throw new Error("The label is available once a courier (AWB) is assigned");
  const { labelUrl } = await generateLabel(order.shipment.shipmentId);
  await setShipmentFields(order._id, { labelUrl });
  return labelUrl;
};

/** Current Shiprocket status string from a tracking payload. */
export const currentStatus = (t) => {
  const td = t?.tracking_data ?? t?.[Object.keys(t ?? {})[0]]?.tracking_data;
  return td?.shipment_track?.[0]?.current_status ?? td?.shipment_status_text ?? null;
};

/**
 * Move an order to the status Shiprocket reports. Only forward along the
 * happy path (a stale courier scan never un-delivers an order); RTO is the
 * one exception. Returns true when the order changed.
 */
export const applyCourierStatus = async (order, rawStatus) => {
  const target = mapShiprocketStatus(rawStatus);
  if (!target || target === order.status) return false;
  if (target !== "returned" && FORWARD.indexOf(target) <= FORWARD.indexOf(order.status)) return false;
  const previousStatus = order.status;
  order.status = target;
  advanceTimeline(order, target, target === "returned" ? { note: "returned to origin by courier" } : {});
  await order.save();
  await notifyOrderStatus(order, { previousStatus });
  return true;
};

/**
 * Pull courier status for every in-flight order. Also retries AWB assignment
 * for shipments that were created without one. Used by the admin "Sync
 * Shiprocket" button and the tracking cron job.
 */
export const syncTracking = async ({ limit = 200 } = {}) => {
  if (!(await getCredentials())) {
    return { synced: 0, updated: 0, errors: [{ message: "Shiprocket is not connected" }] };
  }
  const { shipping } = await getStoreSettings();
  const orders = await Order.find({
    status: mongoose.trusted({ $in: TRACKED }),
    $or: [{ awb: mongoose.trusted({ $ne: null }) }, { "shipment.shipmentId": mongoose.trusted({ $ne: null }) }],
  })
    .sort({ updatedAt: 1 })
    .limit(limit);

  let updated = 0;
  const errors = [];
  for (const order of orders) {
    try {
      if (!order.awb && order.shipment?.shipmentId && shipping.autoAssignAwb) {
        // eslint-disable-next-line no-await-in-loop
        await shipOrder(order);
      }
      if (!order.awb) continue;
      // eslint-disable-next-line no-await-in-loop
      const t = await track(order.awb);
      const status = currentStatus(t);
      // eslint-disable-next-line no-await-in-loop
      if (status && (await applyCourierStatus(order, status))) updated += 1;
      // eslint-disable-next-line no-await-in-loop
      await setShipmentFields(order._id, { lastSyncedAt: new Date() });
    } catch (err) {
      errors.push({ id: order.orderNumber, message: err.message });
    }
  }
  return { synced: orders.length, updated, errors };
};

export default { shipOrder, autoShip, cancelShipment, labelFor, syncTracking, applyCourierStatus };
