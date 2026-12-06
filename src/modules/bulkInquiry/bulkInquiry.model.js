import mongoose from "mongoose";
import { newBulkInquiryId, newBulkItemId, newBulkQuoteLineId } from "../../utils/ids.js";

const { Schema } = mongoose;

/**
 * A bulk request (formerly "bulk inquiry" — same collection, so old documents
 * and old app builds keep working).
 *
 * A bulk request is NOT an order: it never reserves or moves stock, never takes
 * a gateway payment and never appears in revenue / analytics / payments. The
 * admin prices it by hand (quote), issues a tax invoice from its own number
 * series, sends it, and records the payment manually.
 *
 * Status pipeline: received → in_review → quoted → invoiced → paid → completed,
 * or cancelled. `contacted` and `closed` are legacy values still found on old
 * documents; they read as in_review and completed (see bulkRequest.constants.js).
 */

const addressSchema = new Schema(
  {
    line1: { type: String, default: null },
    line2: { type: String, default: null },
    city: { type: String, default: null },
    state: { type: String, default: null },
    pincode: { type: String, default: null },
  },
  { _id: false },
);

const itemSchema = new Schema(
  {
    _id: { type: String, default: newBulkItemId },
    // "product" = a catalogue product, "category" = anything from a category,
    // "custom" = free text.
    kind: { type: String, enum: ["product", "category", "custom"], required: true },
    categoryId: { type: String, default: null },
    categoryName: { type: String, default: null },
    categoryIcon: { type: String, default: null },
    categoryImageUrl: { type: String, default: null },
    customName: { type: String, default: null },
    // Snapshot of the product when the request was made (kind "product"). No
    // price: the store quotes bulk prices by hand.
    productId: { type: String, default: null },
    productName: { type: String, default: null },
    productBrand: { type: String, default: null },
    productImageUrl: { type: String, default: null },
    productCategoryId: { type: String, default: null },
    qty: { type: Number, required: true, min: 1 },
  },
  { versionKey: false },
);

const quoteLineSchema = new Schema(
  {
    _id: { type: String, default: newBulkQuoteLineId },
    productId: { type: String, default: null },
    name: { type: String, required: true },
    hsnCode: { type: String, default: null },
    gstRate: { type: Number, required: true, min: 0 },
    qty: { type: Number, required: true, min: 1 },
    unitPrice: { type: Number, required: true, min: 0 },
    lineTotal: { type: Number, required: true, min: 0 },
  },
  { versionKey: false },
);

const eventSchema = new Schema(
  {
    code: { type: String, required: true },
    label: { type: String, required: true },
    note: { type: String, default: null },
    at: { type: Date, default: Date.now },
    // "customer", "system" or the admin's name.
    by: { type: String, default: null },
  },
  { _id: false },
);

export const BULK_REQUEST_STATUSES_ALL = [
  "received",
  "in_review",
  "quoted",
  "invoiced",
  "paid",
  "completed",
  "cancelled",
  // legacy
  "contacted",
  "closed",
];

const bulkInquirySchema = new Schema(
  {
    _id: { type: String, default: newBulkInquiryId },
    // "BLK-000123". Assigned on create; documents from before bulk requests
    // get one the first time an admin works on them.
    requestNumber: { type: String, default: undefined, unique: true, sparse: true },
    userId: { type: String, default: null, index: true },
    // "app" = sent by a customer from the app; "admin" = entered by staff.
    source: { type: String, enum: ["app", "admin"], default: "app" },

    businessName: { type: String, default: null, trim: true },
    contactName: { type: String, default: null, trim: true },
    email: { type: String, default: null, lowercase: true, trim: true },
    phone: { type: String, default: null },
    items: { type: [itemSchema], default: [] },
    notes: { type: String, default: null },

    billing: {
      businessName: { type: String, default: null },
      contactName: { type: String, default: null },
      email: { type: String, default: null, lowercase: true, trim: true },
      phone: { type: String, default: null },
      gstin: { type: String, default: null },
      address: { type: addressSchema, default: () => ({}) },
    },

    quote: {
      type: new Schema(
        {
          lines: { type: [quoteLineSchema], default: [] },
          subtotal: { type: Number, default: 0 },
          discount: { type: Number, default: 0 },
          delivery: { type: Number, default: 0 },
          total: { type: Number, default: 0 },
          taxableValue: { type: Number, default: 0 },
          tax: {
            cgst: { type: Number, default: 0 },
            sgst: { type: Number, default: 0 },
            igst: { type: Number, default: 0 },
            total: { type: Number, default: 0 },
          },
          notes: { type: String, default: null },
          validUntil: { type: Date, default: null },
          updatedAt: { type: Date, default: null },
        },
        { _id: false },
      ),
      default: null,
    },

    invoice: {
      type: new Schema(
        {
          number: { type: String, default: null },
          revision: { type: Number, default: 0 },
          fyYear: { type: String, default: null },
          issuedAt: { type: Date, default: null },
          total: { type: Number, default: 0 },
          // Private object-storage key of the issued PDF (same bucket as order
          // invoices). Null when storage was unavailable — the PDF is then
          // rendered on demand from the saved quote.
          key: { type: String, default: null },
          sentAt: { type: Date, default: null },
          sentVia: { type: [String], default: [] },
        },
        { _id: false },
      ),
      default: null,
    },

    payment: {
      status: { type: String, enum: ["unpaid", "partial", "paid"], default: "unpaid" },
      amountPaid: { type: Number, default: 0 },
      method: { type: String, enum: ["upi", "bank", "cash", "cheque", "other", null], default: null },
      reference: { type: String, default: null },
      paidAt: { type: Date, default: null },
      note: { type: String, default: null },
    },

    events: { type: [eventSchema], default: [] },

    status: {
      type: String,
      enum: BULK_REQUEST_STATUSES_ALL,
      default: "received",
      index: true,
    },
    // Admin-side working fields (Admin -> Bulk Orders).
    adminNote: { type: String, default: null },

    // --- legacy bulk-inquiry fields (app builds before bulk requests) ---
    name: { type: String, default: null, trim: true },
    institution: { type: String, default: null },
    productsNeeded: { type: String, default: null },
    quantity: { type: String, default: null },
    requiredBy: { type: Date, default: null },
    quotedAmount: { type: Number, default: null },
  },
  { timestamps: true, versionKey: false },
);

bulkInquirySchema.index({ createdAt: -1 });
bulkInquirySchema.index({ "billing.email": 1 });

const BulkInquiry = mongoose.models.BulkInquiry || mongoose.model("BulkInquiry", bulkInquirySchema);
export default BulkInquiry;
