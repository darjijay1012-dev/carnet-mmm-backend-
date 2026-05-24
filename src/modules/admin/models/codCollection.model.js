import mongoose from "mongoose";
import { ulid } from "ulid";

const { Schema } = mongoose;

export const COD_STATUSES = ["Pending", "Collected", "Failed"];

const newCodCollectionId = () => `cod_${ulid()}`;

const codCollectionSchema = new Schema(
  {
    _id: { type: String, default: newCodCollectionId },
    orderId: { type: String, required: true, unique: true, index: true },
    customer: { type: String, required: true },
    customerId: { type: String, default: null, index: true },
    address: { type: String, required: true },
    amount: { type: Number, required: true, min: 0 },
    agentId: { type: String, default: null, index: true },
    agentName: { type: String, default: null },
    zone: { type: String, default: null },
    collectionStatus: { type: String, enum: COD_STATUSES, default: "Pending", index: true },
    collected: { type: Number, default: null },
    confirmedBy: { type: String, default: null },
    confirmedAt: { type: Date, default: null },
    failureReason: { type: String, default: null },
    retryCount: { type: Number, default: 0 },
    date: { type: Date, default: () => new Date(), index: true },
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

const codReconciliationSchema = new Schema(
  {
    date: { type: Date, required: true, index: true },
    agentId: { type: String, required: true, index: true },
    physicalAmount: { type: Number, required: true },
    expectedAmount: { type: Number, required: true },
    variance: { type: Number, required: true },
    matched: { type: Boolean, required: true },
    idempotencyKey: { type: String, default: null, index: true, sparse: true },
    reconciledBy: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

export const CodReconciliation =
  mongoose.models.CodReconciliation ||
  mongoose.model("CodReconciliation", codReconciliationSchema);

const CodCollection =
  mongoose.models.CodCollection || mongoose.model("CodCollection", codCollectionSchema);
export default CodCollection;
