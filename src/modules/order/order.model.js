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
    // What the customer wrote for it (also in variantLabel, for reading).
    texts: { type: [new Schema({ key: String, label: String, value: String }, { _id: false })], default: undefined },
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
    // Weight of the whole line (unit weight × qty) used to price delivery.
    weightKg: { type: Number, default: null },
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
    /**
     * The instrument Razorpay actually charged ("card" | "upi" | "netbanking" |
     * "wallet" | "emi" | "paylater"), read back after capture. `method` above
     * only says online vs cod, which is why the admin used to label every
     * online order "UPI".
     */
    gatewayMethod: { type: String, default: null },
    razorpayOrderId: { type: String, default: null },
    razorpayPaymentId: { type: String, default: null },
    razorpaySignature: { type: String, default: null },
    // Which Razorpay key pair took this payment: null/"live" = the primary keys,
    // "test" = RAZORPAY_TEST_* (admin Test Mode). Refunds must go to the same.
    gatewayMode: { type: String, enum: ["live", "test", null], default: null },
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
    // Manual refunds: the UPI / bank transfer reference the admin entered.
    reference: { type: String, default: null },
    reason: { type: String, default: null },
    processedAt: { type: Date, default: null },
    failureReason: { type: String, default: null },
    // The bank's reference for a processed Razorpay refund (acquirer_data.rrn
    // for UPI, .arn for cards). The customer quotes it to their bank if the
    // money has not shown up after 5–7 working days. Often only known some
    // time after "processed", so the hourly refund check keeps filling it in.
    bankReference: { type: String, default: null },
    // Last time this refund was checked against Razorpay (webhook or cron).
    statusCheckedAt: { type: Date, default: null },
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
    // requested → approved → picked → item_received → received → refunded
    // (or rejected). `received` is "Refund Initiated" — the code predates the
    // item_received step and is kept so stored returns stay valid.
    status: {
      type: String,
      enum: ["requested", "approved", "picked", "item_received", "received", "refunded", "rejected"],
      default: "requested",
    },
    // The reverse shipment collecting the items. Kept apart from the order's
    // own `awb`/`courier` (the outbound delivery) so the customer only ever
    // sees the tracking number of the parcel currently moving.
    pickup: {
      type: new Schema(
        {
          method: { type: String, enum: ["shiprocket", "manual"], default: "manual" },
          shiprocketOrderId: { type: String, default: null },
          shipmentId: { type: String, default: null },
          awb: { type: String, default: null, index: true },
          // Key in services/couriers.js — builds the customer's tracking link.
          courier: { type: String, default: null },
          // Carrier Shiprocket actually assigned (e.g. "Delhivery Reverse").
          courierName: { type: String, default: null },
          courierStatus: { type: String, default: null },
          scheduledAt: { type: Date, default: null },
          pickedAt: { type: Date, default: null },
          deliveredAt: { type: Date, default: null },
          lastSyncedAt: { type: Date, default: null },
          error: { type: String, default: null },
        },
        { _id: false },
      ),
      default: null,
    },
    restocked: { type: Boolean, default: false },
    // Audit trail shown in the admin panel and the app.
    events: {
      type: [
        new Schema(
          { code: String, label: String, note: { type: String, default: null }, at: { type: Date, default: Date.now } },
          { _id: false },
        ),
      ],
      default: [],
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
    businessName: { type: String, default: null },
    gstin: { type: String, default: null },
  },
  { _id: false },
);

const orderSchema = new Schema(
  {
    _id: { type: String, default: newOrderId },
    orderNumber: { type: String, required: true, unique: true, index: true, default: newOrderNumber },
    userId: { type: String, required: true, index: true },
    // Placed from admin Test Mode (only test products). Never shipped through
    // Shiprocket and left out of revenue/analytics figures.
    isTest: { type: Boolean, default: false, index: true },
    orderType: { type: String, enum: ["regular", "bulk"], default: "regular", index: true },
    bulk: {
      type: new Schema({
        qty: Number,
        tierMinQty: Number,
        discountPct: Number,
        unitPriceBefore: Number,
        unitPriceAfter: Number,
        gstin: String,
        businessName: String,
        chargeableWeightKg: Number,
      }, { _id: false }),
      default: null,
    },
    // Used to match a retried checkout to the original address.
    bulkAddressId: String,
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
    // How `delivery` was priced (storeSettings.priceDelivery), kept so support
    // and the invoice can explain the charge. Shiprocket gets `weightKg`.
    deliveryBreakdown: {
      type: new Schema(
        {
          mode: String,
          zone: String,
          weightKg: Number,
          chargeableWeightKg: Number,
          billableWeightKg: Number,
          packagingAllowancePct: Number,
          ratePerKg: Number,
          freeDelivery: Boolean,
        },
        { _id: false },
      ),
      default: null,
    },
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
// Only issued invoices carry a number, and no two may share one. Partial, not
// sparse: every order is created with `invoice.number: null`, and a sparse
// index still indexes an explicit null — so the second un-invoiced order threw
// "invoice.number already exists" and blocked checkout. The filter indexes
// real numbers only. The legacy sparse index is dropped at boot by
// config/indexMigrations.js.
orderSchema.index(
  { "invoice.number": 1 },
  {
    name: "invoice_number_unique",
    unique: true,
    partialFilterExpression: { "invoice.number": { $type: "string" } },
  },
);

export const Refund = mongoose.models.Refund || mongoose.model("Refund", refundSchema);
export const Return = mongoose.models.Return || mongoose.model("Return", returnSchema);

const Order = mongoose.models.Order || mongoose.model("Order", orderSchema);
export default Order;
