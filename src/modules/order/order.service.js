import mongoose from "mongoose";
import env from "../../config/env.js";
import ApiError from "../../utils/ApiError.js";
import { withOptionalTransaction } from "../../utils/tx.js";
import { buildCursorPage, decodeCursor } from "../../utils/pagination.js";
import Address from "../address/address.model.js";
import { gstSummarySafe } from "./tax.summary.js";
import User from "../user/user.model.js";
import Product from "../product/product.model.js";
import { itemKey, lineKey, resolveLine } from "../product/variants.js";
import { moveOrderStock } from "../product/stock.js";
import Cart from "../cart/cart.model.js";
import { couponContext, hydrateCart, getOrCreateCart, resolveCartCoupon } from "../cart/cart.service.js";
import { evaluateCoupon, recordCouponUsage, releaseCouponUsage } from "../coupon/coupon.service.js";
import { cancelPayment, settleOpenCheckouts } from "../payment/payment.service.js";
import { findUnpaidOrder, openCheckout } from "./checkout.service.js";
import { createOrder as createRzpOrder, keyIdFor } from "../../services/razorpay.service.js";
import { buyableFilter, classifyCart, gatewayForTestOrder } from "../testMode/testMode.service.js";
import { resolvePaymentPolicy } from "../admin/settings/paymentPolicy.js";
import { deliveryFor, getStoreSettings, lineWeightKg } from "../admin/settings/storeSettings.js";
import { sendOrderConfirmationEmail } from "./orderEmail.js";
import Order, { Refund, Return } from "./order.model.js";
import {
  canRequestReturn,
  isReturnActive,
  returnLabel,
  returnSummary,
  returnWindowEndsAt,
} from "./returns.controller.js";
import { customerRefundView } from "./refundView.js";
import { notifyOrderPlaced, notifyOrderStatus } from "./orderNotify.js";
import { invoiceBlockReason } from "./invoice.service.js";
import { courierLabel, trackingUrl } from "../../services/couriers.js";
import { autoShip, cancelShipment } from "./shipping.service.js";
import { issueRefund, refundedSoFar, settleRefund } from "./returnFlow.service.js";

/**
 * Refund whatever is still refundable on a paid online order being cancelled.
 * Returns `{ doc, settled }`, or null when there is nothing to refund.
 */
export const refundCancelledOrder = async (order, reason) => {
  if (order.payment?.method !== "online" || order.payment?.status !== "paid" || !order.payment.razorpayPaymentId) {
    return null;
  }
  const remaining = Math.round((order.total - (await refundedSoFar(order._id))) * 100) / 100;
  if (remaining <= 0) return null;
  return issueRefund(order, {
    amount: remaining,
    method: "razorpay",
    reason: `Cancelled: ${reason}`,
    idempotencyKey: `cancel-${order._id}`,
  });
};

const STATUS_LABELS = {
  pending_payment: "Pending Payment",
  placed: "Order Placed",
  confirmed: "Confirmed",
  packed: "Packed",
  dispatched: "Dispatched",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Returned",
};

const ACTIVE_STATUSES = ["placed", "confirmed", "packed", "dispatched", "out_for_delivery"];
const CANCELLABLE = ["pending_payment", "placed", "confirmed", "packed"];

const baseTimeline = () => [
  { code: "placed", label: "Order Placed", at: new Date(), done: true },
  { code: "confirmed", label: "Confirmed", at: null, done: false, upcoming: true },
  { code: "packed", label: "Packed", at: null, done: false, upcoming: true },
  { code: "dispatched", label: "Dispatched", at: null, done: false, upcoming: true },
  { code: "out_for_delivery", label: "Out for Delivery", at: null, done: false, upcoming: true },
  { code: "delivered", label: "Delivered", at: null, done: false, upcoming: true },
];

const snapshotAddress = (addr) => ({
  name: addr.name,
  phone: addr.phone,
  line1: addr.line1,
  line2: addr.line2,
  landmark: addr.landmark,
  city: addr.city,
  state: addr.state,
  pincode: addr.pincode,
  country: addr.country,
  latitude: addr.latitude,
  longitude: addr.longitude,
});

/** Contract C: server-computed so the app never offers an action the API refuses. */
const canCancelOrder = (o) => CANCELLABLE.includes(o.status);

/**
 * `ret` is the order's latest return (any status) and `refund` its latest
 * refund (cancellation or return); both optional.
 */
const orderListItem = (o, ret = null, refund = null) => ({
  id: o._id,
  orderNumber: o.orderNumber,
  orderType: o.orderType ?? "regular",
  bulk: o.bulk ?? null,
  thumbnail: o.items.slice(0, 4).map((i) => i.thumbnail).filter(Boolean),
  items: o.items.length,
  total: o.total,
  status: o.status,
  // A "returned" order reads as its return's stage ("Return Requested",
  // "Refund Processed"…) rather than a flat "Returned" from the moment the
  // customer only asked for one.
  statusLabel:
    (o.status === "returned" && ret && returnLabel(ret)) || (STATUS_LABELS[o.status] ?? o.status),
  paymentMethod: o.payment.method,
  placedAt: o.placedAt,
  expectedDelivery: o.expectedDeliveryAt,
  active: ACTIVE_STATUSES.includes(o.status),
  canCancel: canCancelOrder(o),
  canReturn: canRequestReturn(o, ret),
  refund: customerRefundView(refund),
});

/**
 * Which parcel the customer is tracking. While a return is live it is the
 * return pickup — the outbound AWB is finished and showing it next to a return
 * reads as if the order were being delivered again. Null until the pickup
 * has an AWB.
 */
export const customerTracking = (o, ret) => {
  if (isReturnActive(ret)) {
    const p = ret.pickup;
    return {
      trackingFor: "return",
      awb: p?.awb ?? null,
      courier: p?.awb ? p.courier : null,
      courierLabel: p?.awb ? p.courierName || courierLabel(p.courier) : null,
      trackingUrl: p?.awb ? trackingUrl(p.courier, p.awb) : null,
    };
  }
  return {
    trackingFor: "delivery",
    awb: o.awb,
    courier: o.courier,
    courierLabel: courierLabel(o.courier),
    trackingUrl: trackingUrl(o.courier, o.awb),
  };
};

/**
 * Customer order view. `ret` = latest return, `refund` = that return's latest
 * refund (shown inside returnRequest), `latestRefund` = the order's latest
 * refund of any kind (Contract C `refund`).
 */
const orderResponse = (o, ret = null, refund = null, latestRefund = null) => ({
  id: o._id,
  orderNumber: o.orderNumber,
  orderType: o.orderType ?? "regular",
  bulk: o.bulk ?? null,
  status: o.status,
  // A returned order reads as its return's progress ("Refund Initiated"),
  // which is what the customer actually wants to know.
  statusLabel:
    (o.status === "returned" && ret && returnLabel(ret)) ||
    (STATUS_LABELS[o.status] ?? o.status),
  items: o.items,
  subtotal: o.subtotal,
  delivery: o.delivery,
  deliveryBreakdown: o.deliveryBreakdown ?? null,
  discount: o.discount,
  couponCode: o.couponCode,
  total: o.total,
  currency: o.currency,
  address: o.address,
  payment: {
    method: o.payment.method,
    status: o.payment.status,
    razorpayOrderId: o.payment.razorpayOrderId,
    razorpayPaymentId: o.payment.razorpayPaymentId,
    paidAt: o.payment.paidAt,
    refundedAt: o.payment.refundedAt,
  },
  timeline: o.timeline,
  deliveryAgent: o.deliveryAgent,
  ...customerTracking(o, ret),
  invoiceUrl: o.invoiceUrl,
  invoiceAvailable: invoiceBlockReason(o) === null,
  invoiceUnavailableReason: invoiceBlockReason(o),
  invoiceNumber: o.invoice?.number ?? null,
  returnRequest: returnSummary(ret, refund),
  placedAt: o.placedAt,
  expectedDelivery: o.expectedDeliveryAt,
  canCancel: canCancelOrder(o),
  canReturn: canRequestReturn(o, ret),
  returnWindowEndsAt: returnWindowEndsAt(o),
  refund: customerRefundView(latestRefund),
});

/** Latest refund (cancellation or return) on an order, or null. */
const latestOrderRefund = (orderId) => Refund.findOne({ orderId }).sort({ createdAt: -1 }).lean();

/** Razorpay wants the contact with its country code; the address keeps 10 digits. */
const razorpayContact = (phone) => {
  const digits = String(phone ?? "").replace(/\D/g, "");
  if (digits.length === 10) return `+91${digits}`;
  if (digits.length === 12 && digits.startsWith("91")) return `+${digits}`;
  return phone ?? null;
};

export const quote = async (userId, { addressId, couponCode }) => {
  const [address, cartDoc] = await Promise.all([
    Address.findOne({ _id: addressId, userId, isDeleted: false }).lean(),
    getOrCreateCart(userId),
  ]);
  if (!address) throw ApiError.notFound("ADDRESS_NOT_FOUND");
  if (!cartDoc.items.length) throw ApiError.badRequest("CART_EMPTY", "Cart is empty");

  // Priced for this address's state: in-state and out-of-state rates differ.
  // Hydrating also re-checks the cart's saved coupon and removes it if the
  // cart no longer qualifies.
  const hydrated = await hydrateCart(cartDoc, { state: address.state });
  let code = hydrated.summary.appliedCouponCode;
  let discount = hydrated.summary.discount;
  let couponNotice = hydrated.summary.couponNotice ?? null;

  // A code the client passed explicitly that isn't the cart's saved one.
  // Like the cart's own coupon, an invalid one is dropped with a notice rather
  // than failing the quote: a quote exists to show the customer the real total,
  // and "your coupon was removed because…" is more useful than a dead end.
  const requested = couponCode ? couponCode.trim().toUpperCase() : null;
  if (requested && requested !== code) {
    const r = await resolveCartCoupon({
      code: requested,
      userId,
      subtotal: hydrated.summary.subtotal,
      lines: hydrated.items,
    });
    code = r.code;
    discount = r.discount;
    couponNotice = r.notice ?? couponNotice;
  }
  const subtotal = hydrated.summary.subtotal;
  const delivery = hydrated.summary.delivery;
  const total = Math.max(0, subtotal + delivery - discount);

  // Which methods this order may use, from the admin's payment settings. Was
  // hardcoded to "COD always available" plus a static method list, so the app's
  // checkout ignored every payment setting the store owner configured.
  const policy = await resolvePaymentPolicy({ orderTotal: total, pincode: address.pincode });

  // The GST contained in this total, computed by the same code that prints the
  // invoice so the two can never disagree. Display-only: it is already inside
  // `total`, never added to it.
  const tax = await gstSummarySafe({
    items: hydrated.items,
    discount,
    delivery,
    total,
    address,
  });

  return {
    items: hydrated.items,
    subtotal,
    delivery,
    deliveryBreakdown: hydrated.summary.deliveryBreakdown,
    discount,
    total,
    tax,
    couponCode: code ?? null,
    couponNotice,
    codAvailable: policy.codAvailable,
    codUnavailableReason: policy.codUnavailableReason,
    onlineAvailable: policy.onlineAvailable,
    onlineUnavailableReason: policy.onlineUnavailableReason,
    paymentMode: policy.mode,
    // No hardcoded "Tomorrow by 8 PM": the admin sets each order's ETA.
    paymentMethods: policy.methods,
  };
};

/**
 * Reject a payment method the store does not currently accept.
 *
 * Called twice during placement, deliberately. The client already hides
 * disabled methods, but a stale app — or a forged request — can still ask for
 * one, and the setting can flip between the checkout screen loading and the
 * order being submitted.
 */
const assertMethodAllowed = (method, policy) => {
  if (method === "cod" && !policy.codAvailable) {
    throw ApiError.conflict("COD_UNAVAILABLE", policy.codUnavailableReason);
  }
  if (method === "online" && !policy.onlineAvailable) {
    throw ApiError.conflict("ONLINE_PAYMENT_UNAVAILABLE", policy.onlineUnavailableReason);
  }
};

export const placeOrder = async (userId, { addressId, couponCode, payment }, requestMeta = {}) => {
  let resultOrder;
  let rzpOrder = null;

  // Maintenance mode (Settings → Advanced) blocks new orders server-side too:
  // an app that fetched /config before the switch would otherwise keep going.
  const { general } = await getStoreSettings();
  if (general.maintenanceMode) {
    throw new ApiError(503, "MAINTENANCE", general.maintenanceMessage || "The store is under maintenance. Please try again shortly.");
  }

  // An earlier visit to the payment page may still be holding stock. Usually
  // that is just the customer trying again, so let it go; but if that payment
  // did go through, stop here instead of charging them twice.
  const [visible, alreadyPaid] = await Promise.all([buyableFilter(userId), settleOpenCheckouts(userId)]);
  if (alreadyPaid) {
    throw ApiError.conflict(
      "ALREADY_PAID",
      `Your earlier payment went through, so order #${alreadyPaid.orderNumber} is already placed. You can see it in your orders.`,
    );
  }
  let isTestOrder = false;
  let gateway = "primary";

  await withOptionalTransaction(async (session) => {
      const [address, cartDoc] = await Promise.all([
        Address.findOne({ _id: addressId, userId, isDeleted: false }).session(session),
        Cart.findOne({ userId }).session(session),
      ]);
      if (!address) throw ApiError.notFound("ADDRESS_NOT_FOUND");
      if (!cartDoc || !cartDoc.items.length) throw ApiError.badRequest("CART_EMPTY", "Cart is empty");

      // Amount-independent gate (store mode, blocked pincode, gateway present),
      // so a refusal comes before the cart is priced. The amount-dependent
      // limits are checked again once `total` exists. Nothing is written until
      // every check has passed: on a standalone mongod the surrounding
      // transaction is a no-op fallback that could not undo it.
      assertMethodAllowed(
        payment.method,
        await resolvePaymentPolicy({ pincode: address.pincode }),
      );

      const ids = cartDoc.items.map((i) => i.productId);
      const products = await Product.find({ _id: mongoose.trusted({ $in: ids }), ...visible }).session(session);
      const byId = Object.fromEntries(products.map((p) => [p._id, p]));

      // Test Mode: an all-test cart is a test order (never mixed with real
      // items). Decided before any stock moves, so a refusal leaves nothing behind.
      isTestOrder = classifyCart(products).isTest;
      if (isTestOrder && payment.method === "online") gateway = await gatewayForTestOrder();

      const items = [];
      let subtotal = 0;
      let weightKg = 0;
      const { shipping } = await getStoreSettings();
      // Several lines can be the same item with another name printed on it:
      // together they may not be more than there is.
      const taken = new Map();

      for (const it of cartDoc.items) {
        const product = byId[it.productId];
        if (!product) throw ApiError.badRequest("PRODUCT_UNAVAILABLE", `An item is no longer available`);
        const { variant, label, unitPrice, mrp, stock, needsChoice, photo, texts } = resolveLine(
          product,
          it.variantId,
          it.texts,
        );
        if (needsChoice) {
          throw ApiError.badRequest(
            "CHOICE_UNAVAILABLE",
            `The ${product.name} in your cart is no longer sold in that size or colour. Remove it and choose another.`,
          );
        }
        const key = lineKey(it.productId, it.variantId);
        taken.set(key, (taken.get(key) ?? 0) + it.qty);
        if (taken.get(key) > stock) {
          throw ApiError.badRequest("OUT_OF_STOCK", `Insufficient stock for ${product.name}`);
        }

        const lineTotal = unitPrice * it.qty;
        const lineWeight = lineWeightKg(product, it.qty, shipping);
        subtotal += lineTotal;
        weightKg += lineWeight;
        items.push({
          productId: product._id,
          variantId: variant?._id ?? null,
          name: product.name,
          brand: product.brand,
          variantLabel: label,
          ...(texts.length ? { texts } : {}),
          thumbnail: photo,
          unitPrice,
          mrp,
          qty: it.qty,
          lineTotal,
          categoryId: product.categoryId,
          // Tax snapshot. The invoice must show the SKU, HSN code and GST rate
          // that applied on the order date — re-reading the product at invoice
          // time would silently restate history if the rate changed since.
          sku: variant?.sku ?? product.sku ?? null,
          hsnCode: product.hsnCode ?? null,
          gstRate: product.gstRate ?? null,
          weightKg: lineWeight,
        });
      }

      const priced = await deliveryFor({ subtotal, weightKg, state: address.state });
      // Test orders ship free, matching the cart and checkout quote.
      const deliveryBreakdown = isTestOrder ? { ...priced, delivery: 0, freeDelivery: true } : priced;
      const { delivery } = deliveryBreakdown;
      const code = couponCode ?? cartDoc.appliedCouponCode;
      let discount = 0;
      let couponDoc = null;
      if (code) {
        const r = await evaluateCoupon({
          code,
          userId,
          subtotal,
          ...couponContext(items),
        });
        discount = r.discount;
        couponDoc = r.coupon;
      }
      const total = Math.max(0, subtotal + delivery - discount);

      // Second gate: the COD min/max ceilings, which need the priced total.
      assertMethodAllowed(
        payment.method,
        await resolvePaymentPolicy({ orderTotal: total, pincode: address.pincode }),
      );

      const order = new Order({
        userId,
        isTest: isTestOrder,
        status: payment.method === "cod" ? "placed" : "pending_payment",
        items,
        subtotal,
        delivery,
        deliveryBreakdown,
        discount,
        couponCode: code ?? null,
        total,
        address: snapshotAddress(address),
        payment: { method: payment.method, status: "pending", gatewayMode: gateway === "test" ? "test" : null },
        timeline: baseTimeline(),
        // Left unset (was always now + 36h). The admin sets the expected
        // delivery date from Delivery → Update tracking; the app shows it
        // only once set.
        expectedDeliveryAt: null,
      });
      await order.validate();
      const coupon = couponDoc ? { couponId: couponDoc._id, code: couponDoc.code, discount } : null;

      if (payment.method === "online") {
        // Not an order yet: it becomes one when the payment is confirmed
        // (checkout.service.js). Until then nothing is written to `orders`, the
        // coupon is unspent and the cart stays exactly as it is, so a customer
        // who cancels the payment simply still has their cart.
        rzpOrder = await createRzpOrder({
          amountInPaise: Math.round(total * 100),
          currency: "INR",
          receipt: order.orderNumber,
          notes: { internalOrderId: order._id, userId, ...(isTestOrder ? { testMode: "true" } : {}) },
          gateway,
        });
        order.payment.razorpayOrderId = rzpOrder.id;
        await openCheckout(order, { coupon, session });
      } else {
        await moveOrderStock(items, -1, { withSales: true, session });
        await order.save({ session });
        if (coupon) await recordCouponUsage({ ...coupon, userId, orderId: order._id }, { session });
        // clear cart
        cartDoc.items = [];
        cartDoc.appliedCouponCode = null;
        await cartDoc.save({ session });
      }

      resultOrder = order;
    });

    // Online orders are confirmed by email once the payment is captured
    // (payment.service / webhook); COD orders are confirmed now.
    if (resultOrder.payment.method === "cod") {
      sendOrderConfirmationEmail(resultOrder).catch(() => {});
      autoShip(resultOrder, "placed").catch(() => {});
      notifyOrderPlaced(resultOrder).catch(() => {});
    }

    if (resultOrder.payment.method === "online") return onlineCheckoutResponse(resultOrder, rzpOrder, gateway);
    return { order: orderResponse(resultOrder) };
};

const onlineCheckoutResponse = async (resultOrder, rzpOrder, gateway) => {
      // Never let a prefill lookup fail an order that is already placed.
      const payerEmail = await User.findById(resultOrder.userId)
        .select("email")
        .lean()
        .then((u) => u?.email ?? null)
        .catch(() => null);
      const razorpay = {
        orderId: rzpOrder.id,
        amount: rzpOrder.amount,
        currency: rzpOrder.currency,
        // The key pair this order was created with (test keys in Test Mode).
        keyId: keyIdFor(gateway),
        // Branding on the Razorpay sheet, so the customer sees who they are
        // paying and for what (Contract D). The logo must be an absolute https URL.
        name: "Carnet MMM",
        description: `Order #${resultOrder.orderNumber}`,
        image: env.EMAIL_LOGO_URL,
        prefill: {
          contact: razorpayContact(resultOrder.address.phone),
          name: resultOrder.address.name,
          // Razorpay asks the customer for an email when it is not prefilled,
          // which is an extra field in the middle of paying. We always have
          // one: the account is created by email OTP.
          email: payerEmail,
        },
        theme: { color: "#E8A020" },
        notes: { internalOrderId: resultOrder._id },
      };
    return { order: orderResponse(resultOrder), razorpay };
};

export const listOrders = async (userId, query) => {
  const filter = { userId };
  switch (query.status) {
    case "active":
      filter.status = mongoose.trusted({ $in: ACTIVE_STATUSES.concat("pending_payment") });
      break;
    case "delivered":
      filter.status = "delivered";
      break;
    case "cancelled":
      filter.status = "cancelled";
      break;
    case "returns":
      filter.status = "returned";
      break;
    default:
      break;
  }
  const cursor = decodeCursor(query.cursor);
  if (cursor?.placedAt) {
    filter.placedAt = mongoose.trusted({ $lt: new Date(cursor.placedAt) });
  }

  const docs = await Order.find(filter).sort({ placedAt: -1 }).limit(query.limit + 1).lean();
  const { data, page } = buildCursorPage(docs, query.limit, { secondaryField: "placedAt" });

  // canReturn / refund / return-stage labels for the whole page in two queries.
  const ids = data.map((o) => o._id);
  const [returns, refunds] = ids.length
    ? await Promise.all([
        Return.find({ orderId: mongoose.trusted({ $in: ids }) }).sort({ createdAt: -1 }).lean(),
        Refund.find({ orderId: mongoose.trusted({ $in: ids }) }).sort({ createdAt: -1 }).lean(),
      ])
    : [[], []];
  const firstBy = (rows) => {
    const m = new Map();
    for (const r of rows ?? []) if (!m.has(r.orderId)) m.set(r.orderId, r);
    return m;
  };
  const retBy = firstBy(returns);
  const refundBy = firstBy(refunds);
  return { data: data.map((o) => orderListItem(o, retBy.get(o._id) ?? null, refundBy.get(o._id) ?? null)), page };
};

export const getOrder = async (userId, id) => {
  // The app asks about the payment it has just started by this same id, before
  // there is an order behind it.
  const order = (await Order.findOne({ _id: id, userId })) ?? (await findUnpaidOrder(userId, id));
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  const ret = await Return.findOne({ orderId: order._id }).sort({ createdAt: -1 }).lean();
  const [refund, latestRefund] = await Promise.all([
    ret ? Refund.findOne({ returnId: ret._id }).sort({ createdAt: -1 }).lean() : null,
    latestOrderRefund(order._id),
  ]);
  // Same figure as the tax invoice for this order — see tax.summary.js.
  const tax = await gstSummarySafe(order.toObject ? order.toObject() : order);
  return { ...orderResponse(order, ret, refund, latestRefund), tax };
};

export const cancelOrder = async (userId, id, { reason, notes }) => {
  const order = await Order.findOne({ _id: id, userId });
  if (!order) {
    // Not paid yet, so there is no order to cancel, only a payment to give up
    // (404 when there is neither). If it turns out to be paid, it is an order
    // now and is cancelled and refunded as one.
    const r = await cancelPayment(userId, { orderId: id, reason });
    if (r.order.paymentStatus === "paid") return cancelOrder(userId, id, { reason, notes });
    return orderResponse(await findUnpaidOrder(userId, id));
  }
  if (!CANCELLABLE.includes(order.status)) {
    throw ApiError.conflict("NOT_CANCELLABLE", "Order can no longer be cancelled");
  }
  const previousStatus = order.status;
  order.status = "cancelled";
  order.cancelReason = reason;
  order.cancelNotes = notes ?? null;
  order.timeline.push({ code: "cancelled", label: "Cancelled", at: new Date(), done: true });

  // Paid online: the full amount goes back to the original payment method.
  // Refund first — a gateway failure then leaves the order uncancelled
  // instead of cancelled with the customer's money kept.
  const refund = await refundCancelledOrder(order, reason);

  // restock — best effort
  await moveOrderStock(order.items, +1);

  await order.save();
  if (refund?.settled) await settleRefund(refund.doc);
  // The order never completed, so the coupon it spent goes back to the customer.
  await releaseCouponUsage(order._id).catch(() => {});
  cancelShipment(order).catch(() => {});
  const saved = await Order.findById(order._id);
  // Same message (push + email) the customer gets when the store cancels.
  await notifyOrderStatus(saved, { previousStatus });
  return orderResponse(saved, null, null, await latestOrderRefund(order._id));
};

export const reorder = async (userId, id) => {
  const order = await Order.findOne({ _id: id, userId });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  if (order.orderType === "bulk") {
    throw ApiError.conflict("BULK_REORDER_REQUIRED", "Bulk orders cannot be reordered. Send a new bulk request instead.");
  }

  const cart = await Cart.findOneAndUpdate(
    { userId },
    { $setOnInsert: { userId } },
    { new: true, upsert: true },
  );
  for (const it of order.items) {
    const existing = cart.items.find((i) => itemKey(i) === itemKey(it));
    if (existing) existing.qty += it.qty;
    else cart.items.push({ productId: it.productId, variantId: it.variantId, qty: it.qty, texts: it.texts });
  }
  await cart.save();
  return hydrateCart(cart);
};

export { orderResponse, STATUS_LABELS, CANCELLABLE };
