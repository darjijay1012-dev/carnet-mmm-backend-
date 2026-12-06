import mongoose from "mongoose";
import logger from "../../config/logger.js";
import ApiError from "../../utils/ApiError.js";
import Order, { Refund, Return } from "./order.model.js";
import Product from "../product/product.model.js";
import User from "../user/user.model.js";
import { getStoreSettings } from "../admin/settings/storeSettings.js";
import { createAdminNotification } from "../admin/notifications/notifications.service.js";
import { createRefund, fetchRefund, gatewayFor } from "../../services/razorpay.service.js";
import {
  assignAwb,
  createReturnShipment,
  getCredentials,
  mapReturnCourierStatus,
  schedulePickup,
  track,
} from "../../services/shiprocket.service.js";
import { COURIER_KEYS } from "../../services/couriers.js";
import { currentStatus } from "./shipping.service.js";
import { notifyRefundUpdate, notifyReturnStatus } from "./orderNotify.js";
import { RETURN_STATUS_LABELS, returnLabel } from "./returns.controller.js";
import { addWorkingDays, bankReferenceFromRazorpay } from "./refundView.js";

/**
 * Return + refund lifecycle. The admin panel, the Razorpay and Shiprocket
 * webhooks, the cron jobs and order cancellation all go through here, so a
 * return moves the same way whichever of them triggers the step:
 *
 *   requested ─approve→ approved ─pickup booked→ (approved, pickup.awb set)
 *     ─courier collects→ picked ─delivered to store→ item_received
 *     ─refund→ received ("Refund Initiated") ─Razorpay settles→ refunded
 *
 * A manual (COD / UPI) refund is settled the moment it is recorded.
 */

const round2 = (n) => Math.round(n * 100) / 100;
const t = (op) => mongoose.trusted(op);

/** Statuses a refund may be issued from. Approved = refund without pickup. */
export const REFUNDABLE_RETURN_STATUSES = ["approved", "picked", "item_received"];

const alertAdmin = (title, message, link, dedupeKey) =>
  createAdminNotification({ type: "order", title, message, link, severity: "warning", dedupeKey }).catch(() => {});

// ---------------------------------------------------------------------------
// Status changes
// ---------------------------------------------------------------------------

/** Relabel the order's "returned" timeline step to the return's stage. */
const syncOrderStep = async (order, ret) => {
  if (!order) return;
  const step = order.timeline?.find((s) => s.code === "returned");
  const label = returnLabel(ret);
  if (step && step.label !== label) {
    step.label = label;
    step.at = new Date();
    await order.save();
  }
};

/**
 * Move a return to `status`, log it, relabel the order timeline and notify
 * the customer. `event` picks a notification other than the status's own.
 */
export const setReturnStatus = async (ret, order, status, { note = null, notify = true, event, extra = {} } = {}) => {
  ret.status = status;
  const label = event === "pickup_scheduled" ? "Pickup Scheduled" : (RETURN_STATUS_LABELS[status] ?? status);
  ret.events.push({ code: event ?? status, label, note, at: new Date() });
  await ret.save();
  await syncOrderStep(order, ret);
  if (notify) await notifyReturnStatus(ret, order, { ...extra, ...(event ? { event } : {}) });
  return ret;
};

const logEvent = async (ret, code, label, note = null) => {
  ret.events.push({ code, label, note, at: new Date() });
  await ret.save();
};

const assertStatus = (ret, allowed, action) => {
  if (!allowed.includes(ret.status)) {
    throw ApiError.conflict(
      "INVALID_RETURN_STATE",
      `Cannot ${action} a return that is ${RETURN_STATUS_LABELS[ret.status] ?? ret.status}`,
    );
  }
};

/** The order lines being returned, with the quantities being returned. */
const returnedLines = (ret, order) =>
  (ret.items ?? [])
    .map((it) => {
      const line = order.items?.find((o) => o._id === it.orderItemId);
      return line ? { line, qty: it.qty } : null;
    })
    .filter(Boolean);

// ---------------------------------------------------------------------------
// Pickup
// ---------------------------------------------------------------------------

/**
 * Book the reverse pickup on Shiprocket and assign its AWB. Safe to retry: a
 * shipment created on a previous attempt is reused for the AWB step.
 */
export const bookShiprocketPickup = async (ret, order) => {
  assertStatus(ret, ["approved"], "book a pickup for");
  if (ret.pickup?.awb) throw ApiError.conflict("PICKUP_EXISTS", `Pickup already booked (AWB ${ret.pickup.awb})`);
  if (order?.isTest) {
    throw ApiError.badRequest(
      "TEST_ORDER_NOT_SHIPPABLE",
      "This is a Test Mode order: no real courier is booked. Use “Mark picked up” / “Mark received” instead.",
    );
  }
  if (!(await getCredentials())) {
    throw ApiError.badRequest(
      "SHIPROCKET_NOT_CONFIGURED",
      "Shiprocket is not connected. Add the login in Settings → Shipping, or enter the courier and AWB manually.",
    );
  }

  const { shipping } = await getStoreSettings();
  ret.pickup = ret.pickup ?? { method: "shiprocket" };
  ret.pickup.method = "shiprocket";
  try {
    if (!ret.pickup.shipmentId) {
      const lines = returnedLines(ret, order);
      const items = lines.map(({ line, qty }) => ({
        name: line.name,
        sku: line.sku || line.variantId || line.productId,
        units: qty,
        selling_price: line.unitPrice,
        ...(line.hsnCode ? { hsn: line.hsnCode } : {}),
      }));
      // Line weight is stored for the whole line; scale to the returned qty.
      const weightKg = lines.reduce(
        (a, { line, qty }) => a + (line.weightKg ? (line.weightKg / line.qty) * qty : shipping.defaultProductWeightKg * qty),
        0,
      );
      const email = (await User.findById(order.userId).select("email").lean())?.email ?? null;
      const created = await createReturnShipment(order.toObject(), { _id: ret._id, customerEmail: email }, items, weightKg);
      ret.pickup.shiprocketOrderId = created.shiprocketOrderId;
      ret.pickup.shipmentId = created.shipmentId;
      ret.markModified("pickup");
      await ret.save(); // before the AWB step, so a retry reuses this shipment
    }

    const { awb, courier } = await assignAwb(ret.pickup.shipmentId, { isReturn: true });
    ret.pickup.awb = awb;
    ret.pickup.courier = "shiprocket"; // shiprocket.co/tracking works for any carrier it books
    ret.pickup.courierName = courier;
    ret.pickup.scheduledAt = new Date();
    ret.pickup.error = null;
    // Reverse pickups are normally queued with the AWB; asking again is harmless.
    await schedulePickup(ret.pickup.shipmentId).catch((err) =>
      logger.info({ err: err.message, returnId: ret._id }, "return pickup request not accepted (often already queued)"),
    );
  } catch (err) {
    ret.pickup.error = err.message;
    ret.markModified("pickup");
    await ret.save();
    if (err instanceof ApiError) throw err;
    throw ApiError.badGateway("SHIPROCKET_ERROR", err.message);
  }
  ret.markModified("pickup");
  await setReturnStatus(ret, order, "approved", {
    event: "pickup_scheduled",
    note: `${ret.pickup.courierName ?? "Shiprocket"} · AWB ${ret.pickup.awb}`,
  });
  return ret;
};

/** Record a pickup arranged outside Shiprocket (or correct its AWB). */
export const setManualPickup = async (ret, order, { courier, awb }) => {
  assertStatus(ret, ["approved", "picked"], "set the pickup for");
  if (!COURIER_KEYS.includes(courier)) throw ApiError.badRequest("VALIDATION_ERROR", "Unknown courier");
  const changed = ret.pickup?.awb !== awb;
  ret.pickup = {
    ...(ret.pickup?.toObject?.() ?? ret.pickup ?? {}),
    method: "manual",
    courier,
    courierName: null,
    awb,
    scheduledAt: ret.pickup?.scheduledAt ?? new Date(),
    error: null,
  };
  ret.markModified("pickup");
  if (!changed) {
    await ret.save();
    return ret;
  }
  await setReturnStatus(ret, order, ret.status, { event: "pickup_scheduled", note: `AWB ${awb}` });
  return ret;
};

/** The courier has collected the items. */
export const markPicked = async (ret, order, { note = null, notify = true } = {}) => {
  assertStatus(ret, ["approved"], "mark picked up");
  ret.pickup = ret.pickup ?? { method: "manual" };
  ret.pickup.pickedAt = new Date();
  ret.markModified("pickup");
  return setReturnStatus(ret, order, "picked", { note, notify });
};

/** Put the returned quantities back into stock (once per return). */
export const restockReturn = async (ret, order) => {
  if (ret.restocked) return ret;
  for (const { line, qty } of returnedLines(ret, order)) {
    const update = line.variantId
      ? Product.updateOne({ _id: line.productId, "variants._id": line.variantId }, { $inc: { "variants.$.stock": qty } })
      : Product.updateOne({ _id: line.productId }, { $inc: { stock: qty } });
    // eslint-disable-next-line no-await-in-loop
    await update;
  }
  ret.restocked = true;
  await logEvent(ret, "restocked", "Items restocked");
  return ret;
};

/** The items reached the store. `restock` puts them back into inventory. */
export const markItemReceived = async (ret, order, { restock = false, note = null } = {}) => {
  assertStatus(ret, ["approved", "picked"], "mark received");
  ret.pickup = ret.pickup ?? { method: "manual" };
  ret.pickup.pickedAt = ret.pickup.pickedAt ?? new Date();
  ret.pickup.deliveredAt = new Date();
  ret.markModified("pickup");
  await setReturnStatus(ret, order, "item_received", { note });
  if (restock) await restockReturn(ret, order);
  return ret;
};

/**
 * Apply a courier scan on the return's AWB. Only ever moves forward; the item
 * is never restocked automatically — someone has to check its condition.
 */
export const applyReturnCourierStatus = async (ret, raw) => {
  const target = mapReturnCourierStatus(raw);
  ret.pickup.courierStatus = raw || ret.pickup.courierStatus;
  ret.pickup.lastSyncedAt = new Date();
  ret.markModified("pickup");
  const order = await Order.findById(ret.orderId);
  let changed = false;
  if (target === "picked" && ret.status === "approved") {
    await markPicked(ret, order, { note: "courier scan" });
    changed = true;
  } else if (target === "item_received" && ["approved", "picked"].includes(ret.status)) {
    await markItemReceived(ret, order, { note: "delivered to store" });
    changed = true;
    alertAdmin(
      `Return received for #${order?.orderNumber}`,
      "The courier delivered the returned items. Check them and issue the refund.",
      `/returns?open=${ret._id}`,
      `return-received-${ret._id}`,
    );
  } else {
    await ret.save();
  }
  return changed;
};

/** Pull courier status for every return whose pickup is in flight. */
export const syncReturnTracking = async ({ limit = 200 } = {}) => {
  if (!(await getCredentials())) return { synced: 0, updated: 0, errors: [] };
  const rets = await Return.find({
    status: t({ $in: ["approved", "picked"] }),
    "pickup.awb": t({ $ne: null }),
  })
    .sort({ updatedAt: 1 })
    .limit(limit);
  let updated = 0;
  const errors = [];
  for (const ret of rets) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const status = currentStatus(await track(ret.pickup.awb));
      // eslint-disable-next-line no-await-in-loop
      if (status && (await applyReturnCourierStatus(ret, status))) updated += 1;
    } catch (err) {
      errors.push({ id: ret._id, message: err.message });
    }
  }
  return { synced: rets.length, updated, errors };
};

// ---------------------------------------------------------------------------
// Refunds
// ---------------------------------------------------------------------------

/** Sum of refunds on an order that have not failed. */
export const refundedSoFar = async (orderId) =>
  round2(
    (await Refund.find({ orderId, status: t({ $ne: "failed" }) }).lean()).reduce((a, r) => a + (r.amount ?? 0), 0),
  );

/** How the money goes back: to the original online payment, else by hand. */
export const defaultRefundMethod = (order) =>
  order.payment?.method === "online" && order.payment?.razorpayPaymentId ? "razorpay" : "manual";

/**
 * Create a refund on `order`. Razorpay refunds go back to the customer's
 * original payment automatically; `manual` records money already sent by
 * UPI / bank transfer (COD orders). Settles immediately when processed.
 */
export const issueRefund = async (
  order,
  { amount, method, reference = null, reason = null, returnId = null, idempotencyKey = null },
) => {
  // A failed attempt doesn't count: the same key must be able to try again,
  // or a refund Razorpay rejected could never be retried.
  if (idempotencyKey) {
    const prior = await Refund.findOne({ idempotencyKey, status: t({ $ne: "failed" }) });
    if (prior) return { doc: prior, settled: false };
  }
  amount = round2(Number(amount));
  if (!(amount > 0)) throw ApiError.badRequest("VALIDATION_ERROR", "Refund amount must be more than 0");
  const refundable = round2(order.total - (await refundedSoFar(order._id)));
  if (amount > refundable + 0.001) {
    throw ApiError.badRequest("REFUND_TOO_LARGE", `At most ₹${refundable} can be refunded on this order`);
  }

  method = method ?? defaultRefundMethod(order);
  if (method === "razorpay" && defaultRefundMethod(order) !== "razorpay") {
    throw ApiError.badRequest(
      "REFUND_METHOD_UNAVAILABLE",
      order.payment?.method === "cod"
        ? "This was a Cash on Delivery order. Send the money by UPI/bank transfer and record it as a manual refund."
        : "No captured online payment found for this order. Record the refund as manual instead.",
    );
  }

  let providerRefundId = null;
  let status = "processed";
  if (method === "razorpay") {
    const rzp = await createRefund({
      paymentId: order.payment.razorpayPaymentId,
      gateway: gatewayFor(order),
      amountInPaise: Math.round(amount * 100),
      notes: { orderNumber: order.orderNumber, ...(returnId ? { returnId } : {}), ...(reason ? { reason } : {}) },
    });
    providerRefundId = rzp?.id ?? null;
    status = rzp?.status === "processed" ? "processed" : rzp?.status === "failed" ? "failed" : "pending";
  }

  const doc = await Refund.create({
    paymentId: order.payment?._id ?? `pmt_${order._id}`,
    orderId: order._id,
    returnId,
    amount,
    method,
    status: status === "processed" ? "pending" : status, // settleRefund flips it
    providerRefundId,
    reference,
    reason,
    idempotencyKey,
    // Razorpay usually processes within hours; the bank then takes 5–7
    // working days. Re-set from processedAt once Razorpay processes it.
    expectedBy: addWorkingDays(new Date(), 7),
    statusCheckedAt: method === "razorpay" ? new Date() : null,
  });
  logger.info({ refundId: doc._id, orderId: order._id, method, status }, "refund created");
  return { doc, settled: status === "processed" };
};

/**
 * Mark a refund processed and finish whatever it was paying for. Idempotent.
 * "Processed" is Razorpay's word for "sent to the customer's bank" — the
 * customer is told it reaches their bank in 5–7 working days, never that it
 * has arrived. `bankReference` is the RRN/ARN from Razorpay, when known.
 */
export const settleRefund = async (refundDoc, { bankReference = null } = {}) => {
  const refund = refundDoc.save ? refundDoc : await Refund.findById(refundDoc._id);
  const transitioned = refund.status !== "processed";
  if (transitioned) {
    refund.status = "processed";
    refund.processedAt = new Date();
    refund.failureReason = null;
    if (refund.method === "razorpay") {
      refund.expectedBy = addWorkingDays(refund.processedAt, 7);
      refund.statusCheckedAt = new Date();
    }
  }
  if (bankReference && refund.bankReference !== bankReference) refund.bankReference = bankReference;
  if (transitioned || refund.isModified?.("bankReference")) await refund.save();

  const order = await Order.findById(refund.orderId);
  if (order && (await refundedSoFar(order._id)) >= order.total - 0.01 && order.payment.status !== "refunded") {
    // Only a full refund flips the payment; a partial return leaves it paid.
    order.payment.status = "refunded";
    order.payment.refundedAt = new Date();
    await order.save();
  }

  if (refund.returnId) {
    const ret = await Return.findById(refund.returnId);
    if (ret && ret.status !== "refunded") {
      await setReturnStatus(ret, order, "refunded", {
        extra: { amount: refund.amount, method: refund.method, bankReference: refund.bankReference ?? null },
      });
    }
  } else if (transitioned && order) {
    // A cancellation refund has no return to carry the message: tell the
    // customer here that Razorpay has processed it.
    await notifyRefundUpdate(order, refund, "processed");
  }
  return refund;
};

/** Razorpay rejected the refund: record why and hand the return back to the admin. */
export const failRefund = async (refundDoc, reason) => {
  const refund = refundDoc.save ? refundDoc : await Refund.findById(refundDoc._id);
  if (refund.status === "failed") return refund;
  refund.status = "failed";
  refund.failureReason = reason || "Refund failed at the payment gateway";
  await refund.save();

  const order = await Order.findById(refund.orderId);
  if (refund.returnId) {
    const ret = await Return.findById(refund.returnId);
    if (ret && ret.status === "received") {
      // Back to the stage it was at before the refund, so it can be retried.
      const back = ret.pickup?.deliveredAt ? "item_received" : ret.pickup?.pickedAt ? "picked" : "approved";
      await setReturnStatus(ret, order, back, { note: `Refund failed: ${refund.failureReason}`, notify: false });
    }
  }
  // "Refund delayed — our team is on it": honest, and the admin is alerted below.
  if (order) await notifyRefundUpdate(order, refund, "failed");
  alertAdmin(
    `Refund failed on #${order?.orderNumber ?? refund.orderId}`,
    `₹${refund.amount}: ${refund.failureReason}. Retry it from the Returns page.`,
    refund.returnId ? `/returns?open=${refund.returnId}` : `/orders/${order?.orderNumber ?? refund.orderId}`,
    `refund-failed-${refund._id}`,
  );
  return refund;
};

/**
 * Ask Razorpay where a pending refund is, and apply the answer. Razorpay's
 * refund status is the source of truth: pending stays "Refund initiated",
 * processed settles it, failed hands it back to the admin. Every check is
 * stamped on statusCheckedAt.
 */
export const syncRefund = async (refundDoc) => {
  if (refundDoc.method !== "razorpay" || refundDoc.status !== "pending" || !refundDoc.providerRefundId) return refundDoc;
  const order = await Order.findById(refundDoc.orderId).lean();
  const rzp = await fetchRefund({
    paymentId: order?.payment?.razorpayPaymentId,
    refundId: refundDoc.providerRefundId,
    gateway: gatewayFor(order),
  });
  const doc = refundDoc.save ? refundDoc : await Refund.findById(refundDoc._id);
  doc.statusCheckedAt = new Date();
  if (rzp?.status === "processed") return settleRefund(doc, { bankReference: bankReferenceFromRazorpay(rzp) });
  if (rzp?.status === "failed") return failRefund(doc, rzp?.error_description ?? null);
  await doc.save();
  return doc;
};

/**
 * Processed Razorpay refunds often get their RRN/ARN only after a while. Ask
 * again so the customer can quote it to their bank. Never throws.
 */
export const refreshBankReference = async (refundDoc) => {
  if (refundDoc.method !== "razorpay" || refundDoc.status !== "processed" || refundDoc.bankReference) return refundDoc;
  if (!refundDoc.providerRefundId) return refundDoc;
  const order = await Order.findById(refundDoc.orderId).lean();
  const rzp = await fetchRefund({
    paymentId: order?.payment?.razorpayPaymentId,
    refundId: refundDoc.providerRefundId,
    gateway: gatewayFor(order),
  });
  const doc = refundDoc.save ? refundDoc : await Refund.findById(refundDoc._id);
  doc.statusCheckedAt = new Date();
  const ref = bankReferenceFromRazorpay(rzp);
  if (ref) doc.bankReference = ref;
  await doc.save();
  return doc;
};

/** Cron fallback for a missed or unconfigured refund webhook. */
export const syncPendingRefunds = async ({ limit = 100, minAgeMs = 2 * 60 * 1000 } = {}) => {
  const pending = await Refund.find({
    method: "razorpay",
    status: "pending",
    providerRefundId: t({ $ne: null }),
    // A just-created refund is skipped by the frequent sync (its webhook is
    // probably on the way); the hourly re-check passes 0 and checks them all.
    ...(minAgeMs > 0 ? { createdAt: t({ $lte: new Date(Date.now() - minAgeMs) }) } : {}),
  })
    .sort({ createdAt: 1 })
    .limit(limit);
  let settled = 0;
  const errors = [];
  for (const r of pending) {
    try {
      // eslint-disable-next-line no-await-in-loop
      const after = await syncRefund(r);
      if (after.status !== "pending") settled += 1;
    } catch (err) {
      errors.push({ id: r._id, message: err.message });
    }
  }
  return { checked: pending.length, settled, errors };
};

/** Refund the returned items. Moves the return to Refund Initiated / Refunded. */
export const refundReturn = async (ret, order, { amount, method, reference, idempotencyKey }) => {
  if (idempotencyKey) {
    const prior = await Refund.findOne({ idempotencyKey, status: t({ $ne: "failed" }) });
    if (prior) return prior;
  }
  assertStatus(ret, REFUNDABLE_RETURN_STATUSES, "refund");
  const { doc, settled } = await issueRefund(order, {
    amount,
    method,
    reference,
    returnId: ret._id,
    idempotencyKey,
    reason: `Return ${ret._id}`,
  });
  // Instant (manual) refunds skip the "initiated" message and go straight to "refunded".
  await setReturnStatus(ret, order, "received", {
    notify: !settled,
    extra: { amount: doc.amount, method: doc.method },
    note: doc.method === "manual" ? `Manual refund${doc.reference ? ` · ref ${doc.reference}` : ""}` : "Razorpay refund",
  });
  if (settled) await settleRefund(doc);
  return Refund.findById(doc._id);
};

/** Latest refund recorded against a return. */
export const latestRefundFor = (returnId) => Refund.findOne({ returnId }).sort({ createdAt: -1 });

export default {
  bookShiprocketPickup,
  setManualPickup,
  markPicked,
  markItemReceived,
  restockReturn,
  applyReturnCourierStatus,
  syncReturnTracking,
  issueRefund,
  settleRefund,
  failRefund,
  syncRefund,
  refreshBankReference,
  syncPendingRefunds,
  refundReturn,
};
