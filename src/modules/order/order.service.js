import mongoose from "mongoose";
import env from "../../config/env.js";
import ApiError from "../../utils/ApiError.js";
import { withOptionalTransaction } from "../../utils/tx.js";
import { buildCursorPage, decodeCursor } from "../../utils/pagination.js";
import Address from "../address/address.model.js";
import { gstSummarySafe } from "./tax.summary.js";
import User from "../user/user.model.js";
import Product from "../product/product.model.js";
import Cart from "../cart/cart.model.js";
import { couponContext, hydrateCart, getOrCreateCart, resolveCartCoupon } from "../cart/cart.service.js";
import { evaluateCoupon, releaseCouponUsage } from "../coupon/coupon.service.js";
import { CouponUsage } from "../coupon/coupon.model.js";
import { createOrder as createRzpOrder } from "../../services/razorpay.service.js";
import { resolvePaymentPolicy } from "../admin/settings/paymentPolicy.js";
import { deliveryFor, getStoreSettings, lineWeightKg } from "../admin/settings/storeSettings.js";
import { sendOrderConfirmationEmail } from "./orderEmail.js";
import Order, { Refund, Return } from "./order.model.js";
import { isReturnActive, returnLabel, returnSummary } from "./returns.controller.js";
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

const orderListItem = (o) => ({
  id: o._id,
  orderNumber: o.orderNumber,
  thumbnail: o.items.slice(0, 4).map((i) => i.thumbnail).filter(Boolean),
  items: o.items.length,
  total: o.total,
  status: o.status,
  statusLabel: STATUS_LABELS[o.status] ?? o.status,
  paymentMethod: o.payment.method,
  placedAt: o.placedAt,
  expectedDelivery: o.expectedDeliveryAt,
  active: ACTIVE_STATUSES.includes(o.status),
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

const orderResponse = (o, ret = null, refund = null) => ({
  id: o._id,
  orderNumber: o.orderNumber,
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
});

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
    estimatedDelivery: "Tomorrow by 8 PM",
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

  await withOptionalTransaction(async (session) => {
      const [address, cartDoc] = await Promise.all([
        Address.findOne({ _id: addressId, userId, isDeleted: false }).session(session),
        Cart.findOne({ userId }).session(session),
      ]);
      if (!address) throw ApiError.notFound("ADDRESS_NOT_FOUND");
      if (!cartDoc || !cartDoc.items.length) throw ApiError.badRequest("CART_EMPTY", "Cart is empty");

      // Amount-independent gate (store mode, blocked pincode, gateway present),
      // checked BEFORE the loop below decrements stock. On a standalone mongod
      // the surrounding transaction is a no-op fallback, so a rejection after
      // the loop would leave stock decremented for an order that was never
      // created. The amount-dependent limits are re-checked once `total` exists.
      assertMethodAllowed(
        payment.method,
        await resolvePaymentPolicy({ pincode: address.pincode }),
      );

      const ids = cartDoc.items.map((i) => i.productId);
      const products = await Product.find({ _id: mongoose.trusted({ $in: ids }), isActive: true }).session(session);
      const byId = Object.fromEntries(products.map((p) => [p._id, p]));

      const items = [];
      let subtotal = 0;
      let weightKg = 0;
      const { shipping } = await getStoreSettings();

      for (const it of cartDoc.items) {
        const product = byId[it.productId];
        if (!product) throw ApiError.badRequest("PRODUCT_UNAVAILABLE", `An item is no longer available`);
        const variant = it.variantId ? product.variants.find((v) => v._id === it.variantId) : null;
        const unitPrice = variant?.salePrice ?? product.salePrice;
        const mrp = variant?.mrp ?? product.mrp;
        const stock = variant?.stock ?? product.stock;
        if (it.qty > stock) {
          throw ApiError.badRequest("OUT_OF_STOCK", `Insufficient stock for ${product.name}`);
        }

        // decrement stock atomically
        if (variant) {
          await Product.updateOne(
            { _id: product._id, "variants._id": variant._id },
            { $inc: { "variants.$.stock": -it.qty, salesCount: it.qty } },
            { session },
          );
        } else {
          await Product.updateOne(
            { _id: product._id },
            { $inc: { stock: -it.qty, salesCount: it.qty } },
            { session },
          );
        }

        const lineTotal = unitPrice * it.qty;
        const lineWeight = lineWeightKg(product, it.qty, shipping);
        subtotal += lineTotal;
        weightKg += lineWeight;
        items.push({
          productId: product._id,
          variantId: it.variantId,
          name: product.name,
          brand: product.brand,
          variantLabel: variant?.name ?? null,
          thumbnail: product.thumbnail ?? product.images?.[0] ?? null,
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

      const deliveryBreakdown = await deliveryFor({ subtotal, weightKg, state: address.state });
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

      const [order] = await Order.create(
        [
          {
            userId,
            status: payment.method === "cod" ? "placed" : "pending_payment",
            items,
            subtotal,
            delivery,
            deliveryBreakdown,
            discount,
            couponCode: code ?? null,
            total,
            address: snapshotAddress(address),
            payment: { method: payment.method, status: "pending" },
            timeline: baseTimeline(),
            expectedDeliveryAt: new Date(Date.now() + 36 * 60 * 60 * 1000),
          },
        ],
        { session },
      );

      if (couponDoc) {
        await CouponUsage.create(
          [{ couponId: couponDoc._id, code: couponDoc.code, userId, orderId: order._id, discount }],
          { session },
        );
        couponDoc.usedCount = (couponDoc.usedCount ?? 0) + 1;
        await couponDoc.save({ session });
      }

      if (payment.method === "online") {
        rzpOrder = await createRzpOrder({
          amountInPaise: Math.round(total * 100),
          currency: "INR",
          receipt: order.orderNumber,
          notes: { internalOrderId: order._id, userId },
        });
        order.payment.razorpayOrderId = rzpOrder.id;
        await order.save({ session });
      }

      // clear cart
      cartDoc.items = [];
      cartDoc.appliedCouponCode = null;
      await cartDoc.save({ session });

      resultOrder = order;
    });

    // Online orders are confirmed by email once the payment is captured
    // (payment.service / webhook); COD orders are confirmed now.
    if (resultOrder.payment.method === "cod") {
      sendOrderConfirmationEmail(resultOrder).catch(() => {});
      autoShip(resultOrder, "placed").catch(() => {});
    }

    const response = { order: orderResponse(resultOrder) };
    if (resultOrder.payment.method === "online") {
      // Never let a prefill lookup fail an order that is already placed.
      const payerEmail = await User.findById(userId)
        .select("email")
        .lean()
        .then((u) => u?.email ?? null)
        .catch(() => null);
      response.razorpay = {
        orderId: rzpOrder.id,
        amount: rzpOrder.amount,
        currency: rzpOrder.currency,
        keyId: env.RAZORPAY_KEY_ID,
        prefill: {
          contact: resultOrder.address.phone,
          name: resultOrder.address.name,
          // Razorpay asks the customer for an email when it is not prefilled,
          // which is an extra field in the middle of paying. We always have
          // one: the account is created by email OTP.
          email: payerEmail,
        },
        theme: { color: "#E8A020" },
        notes: { internalOrderId: resultOrder._id },
      };
    }
    return response;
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
  return { data: data.map(orderListItem), page };
};

export const getOrder = async (userId, id) => {
  const order = await Order.findOne({ _id: id, userId });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  const ret = await Return.findOne({ orderId: order._id }).sort({ createdAt: -1 }).lean();
  const refund = ret ? await Refund.findOne({ returnId: ret._id }).sort({ createdAt: -1 }).lean() : null;
  // Same figure as the tax invoice for this order — see tax.summary.js.
  const tax = await gstSummarySafe(order.toObject ? order.toObject() : order);
  return { ...orderResponse(order, ret, refund), tax };
};

export const cancelOrder = async (userId, id, { reason, notes }) => {
  const order = await Order.findOne({ _id: id, userId });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");
  if (!CANCELLABLE.includes(order.status)) {
    throw ApiError.conflict("NOT_CANCELLABLE", "Order can no longer be cancelled");
  }
  order.status = "cancelled";
  order.cancelReason = reason;
  order.cancelNotes = notes ?? null;
  order.timeline.push({ code: "cancelled", label: "Cancelled", at: new Date(), done: true });

  // Paid online: the full amount goes back to the original payment method.
  // Refund first — a gateway failure then leaves the order uncancelled
  // instead of cancelled with the customer's money kept.
  const refund = await refundCancelledOrder(order, reason);

  // restock — best effort
  for (const item of order.items) {
    if (item.variantId) {
      await Product.updateOne(
        { _id: item.productId, "variants._id": item.variantId },
        { $inc: { "variants.$.stock": item.qty } },
      );
    } else {
      await Product.updateOne({ _id: item.productId }, { $inc: { stock: item.qty } });
    }
  }

  await order.save();
  if (refund?.settled) await settleRefund(refund.doc);
  // The order never completed, so the coupon it spent goes back to the customer.
  await releaseCouponUsage(order._id).catch(() => {});
  cancelShipment(order).catch(() => {});
  return orderResponse(await Order.findById(order._id));
};

export const reorder = async (userId, id) => {
  const order = await Order.findOne({ _id: id, userId });
  if (!order) throw ApiError.notFound("ORDER_NOT_FOUND");

  const cart = await Cart.findOneAndUpdate(
    { userId },
    { $setOnInsert: { userId } },
    { new: true, upsert: true },
  );
  for (const it of order.items) {
    const existing = cart.items.find((i) => i.productId === it.productId && i.variantId === it.variantId);
    if (existing) existing.qty += it.qty;
    else cart.items.push({ productId: it.productId, variantId: it.variantId, qty: it.qty });
  }
  await cart.save();
  return hydrateCart(cart);
};

export { orderResponse, STATUS_LABELS };
