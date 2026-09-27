import mongoose from "mongoose";
import {
  newOrderId,
  newOrderItemId,
  newOrderNumber,
  newPaymentId,
  newRefundId,
  newReturnId,
} from "../../utils/ids.js";

const { Schema } = mongoose;

const orderItemSchema = new Schema(
  {
    _id: { type: String, default: newOrderItemId },
    productId: { type: String, required: true, index: true },
    variantId: { type: String, default: null },
    name: { type: String, required: true },
    brand: { type: String, required: true },
    variantLabel: { type: String, default: null },
    thumbnail: { type: String, default: null },
    unitPrice: { type: Number, required: true },
    mrp: { type: Number, required: true },
    qty: { type: Number, required: true },
    lineTotal: { type: Number, required: true },
    categoryId: { type: String, default: null },
    // Tax snapshots captured at order creation. An invoice must show the rate
    // and code that applied on the order date, not whatever the product carries
    // today. Null on orders placed before this field existed — the invoice
    // service resolves those from the live Product at generation time.
    sku: { type: String, default: null },
    hsnCode: { type: String, default: null },
    gstRate: { type: Number, default: null },
  },
  { _id: true, versionKey: false },
);

const timelineEntrySchema = new Schema(
  {
    label: { type: String, required: true },
    code: { type: String, required: true },
    at: { type: Date, default: null },
    done: { type: Boolean, default: false },
    active: { type: Boolean, default: false },
    upcoming: { type: Boolean, default: false },
  },
  { _id: false },
);

const paymentSchema = new Schema(
  {
    _id: { type: String, default: newPaymentId },
    method: { type: String, enum: ["online", "cod"], required: true },
    status: {
      type: String,
      enum: ["pending", "authorized", "paid", "failed", "refunded", "cancelled"],
      default: "pending",
    },
    razorpayOrderId: { type: String, default: null },
    razorpayPaymentId: { type: String, default: null },
    razorpaySignature: { type: String, default: null },
    paidAt: { type: Date, default: null },
    refundedAt: { type: Date, default: null },
  },
  { _id: true, versionKey: false },
);

const refundSchema = new Schema(
  {
    _id: { type: String, default: newRefundId },
    paymentId: { type: String, required: true, index: true },
    orderId: { type: String, required: true, index: true },
    // Set when the refund settles a return; null for cancellation refunds.
    returnId: { type: String, default: null, index: true },
    method: { type: String, enum: ["razorpay", "wallet", "manual", null], default: null },
    idempotencyKey: { type: String, default: null, index: { sparse: true } },
    amount: { type: Number, required: true },
    status: {
      type: String,
      enum: ["pending", "processed", "failed"],
      default: "pending",
    },
    expectedBy: { type: Date, default: null },
    providerRefundId: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

const returnItemSchema = new Schema(
  {
    orderItemId: { type: String, required: true },
    qty: { type: Number, required: true, min: 1 },
  },
  { _id: false },
);

const returnSchema = new Schema(
  {
    _id: { type: String, default: newReturnId },
    orderId: { type: String, required: true, index: true },
    userId: { type: String, required: true, index: true },
    items: { type: [returnItemSchema], required: true },
    reason: { type: String, required: true },
    notes: { type: String, default: null },
    photos: { type: [String], default: [] },
    status: {
      type: String,
      enum: ["requested", "approved", "picked", "received", "refunded", "rejected"],
      default: "requested",
    },
  },
  { timestamps: true, versionKey: false },
);

const addressSnapshotSchema = new Schema(
  {
    name: String,
    phone: String,
    line1: String,
    line2: String,
    landmark: String,
    city: String,
    state: String,
    pincode: String,
    country: { type: String, default: "IN" },
    latitude: Number,
    longitude: Number,
    // B2B buyer GSTIN. Nothing populates this yet — checkout does not capture it.
    // It exists now because invoices are immutable under GST: any invoice issued
    // before capture ships would permanently lack it, blocking input tax credit
    // for that buyer and requiring a credit note plus re-issue to correct.
    gstin: { type: String, default: null },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    _id: { type: String, default: newOrderId },
    orderNumber: { type: String, required: true, unique: true, index: true, default: newOrderNumber },
    userId: { type: String, required: true, index: true },
    status: {
      type: String,
      enum: [
        "pending_payment",
        "placed",
        "confirmed",
        "packed",
        "dispatched",
        "out_for_delivery",
        "delivered",
        "cancelled",
        "returned",
      ],
      default: "pending_payment",
      index: true,
    },
    items: { type: [orderItemSchema], required: true },
    subtotal: { type: Number, required: true },
    delivery: { type: Number, required: true, default: 0 },
    discount: { type: Number, required: true, default: 0 },
    couponCode: { type: String, default: null },
    total: { type: Number, required: true },
    currency: { type: String, default: "INR" },
    address: { type: addressSnapshotSchema, required: true },
    payment: { type: paymentSchema, required: true },
    timeline: { type: [timelineEntrySchema], default: [] },
    deliveryAgent: {
      type: new Schema(
        {
          name: String,
          phone: String,
          rating: Number,
          avatarUrl: String,
          initials: String,
        },
        { _id: false },
      ),
      default: null,
    },
    awb: { type: String, default: null },
    // Shiprocket booking for this order (order/shipping.service.js).
    shipment: {
      type: new Schema(
        {
          provider: { type: String, default: null },
          shiprocketOrderId: { type: String, default: null },
          shipmentId: { type: String, default: null, index: true },
          labelUrl: { type: String, default: null },
          pickupScheduledAt: { type: Date, default: null },
          cancelledAt: { type: Date, default: null },
          lastSyncedAt: { type: Date, default: null },
          error: { type: String, default: null },
          createdAt: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    courier: { type: String, default: null },
    // Legacy field, retained and unused. The invoice block below supersedes it.
    invoiceUrl: { type: String, default: null },
    // Issued tax invoice. `key` is the R2 object key, never a URL — invoice URLs
    // are signed and expire, so persisting one would store a dead link.
    invoice: {
      number: { type: String, default: null },
      key: { type: String, default: null },
      issuedAt: { type: Date, default: null },
      fyYear: { type: String, default: null },
      generated: { type: Boolean, default: false },
    },
    expectedDeliveryAt: { type: Date, default: null },
    placedAt: { type: Date, default: () => new Date() },
    // Set once the order-confirmation email is sent; guards against the
    // payment verify call and the Razorpay webhook both sending it.
    confirmationEmailSentAt: { type: Date, default: null },
    cancelReason: { type: String, default: null },
    cancelNotes: { type: String, default: null },
    // Admin-panel extensions
    internalNote: { type: String, default: null },
    zone: { type: String, default: null, index: true },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret._id;
        return ret;
      },
    },
  },
);

orderSchema.index({ userId: 1, placedAt: -1 });
orderSchema.index({ status: 1, placedAt: -1 });
// Sparse: only issued invoices carry a number, and no two may share one.
orderSchema.index({ "invoice.number": 1 }, { unique: true, sparse: true });

export const Refund = mongoose.models.Refund || mongoose.model("Refund", refundSchema);
export const Return = mongoose.models.Return || mongoose.model("Return", returnSchema);

const Order = mongoose.models.Order || mongoose.model("Order", orderSchema);
export default Order;
