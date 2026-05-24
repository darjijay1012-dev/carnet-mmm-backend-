import mongoose from "mongoose";
import { ulid } from "ulid";

const { Schema } = mongoose;

const newMovementId = () => `mv_${ulid()}`;

const inventoryMovementSchema = new Schema(
  {
    _id: { type: String, default: newMovementId },
    productId: { type: String, required: true, index: true },
    variantId: { type: String, default: null },
    type: {
      type: String,
      enum: ["restock", "adjust", "sale", "return", "restock-request"],
      required: true,
      index: true,
    },
    delta: { type: Number, required: true },
    previousStock: { type: Number, default: null },
    newStock: { type: Number, default: null },
    requestedQty: { type: Number, default: null },
    reason: { type: String, default: "" },
    note: { type: String, default: "" },
    actorId: { type: String, default: null, index: true },
    actorName: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

const InventoryMovement =
  mongoose.models.InventoryMovement ||
  mongoose.model("InventoryMovement", inventoryMovementSchema);
export default InventoryMovement;
