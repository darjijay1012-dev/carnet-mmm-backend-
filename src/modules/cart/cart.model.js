import mongoose from "mongoose";
import { newCartId, newCartItemId } from "../../utils/ids.js";

const { Schema } = mongoose;

const cartItemSchema = new Schema(
  {
    _id: { type: String, default: newCartItemId },
    productId: { type: String, required: true, index: true },
    variantId: { type: String, default: null },
    // What the customer wrote for it, e.g. the name to print.
    texts: { type: [new Schema({ key: String, value: String }, { _id: false })], default: undefined },
    qty: { type: Number, required: true, min: 1 },
    addedAt: { type: Date, default: () => new Date() },
  },
  { _id: true, versionKey: false },
);

const cartSchema = new Schema(
  {
    _id: { type: String, default: newCartId },
    userId: { type: String, required: true, unique: true, index: true },
    items: { type: [cartItemSchema], default: [] },
    appliedCouponCode: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

const Cart = mongoose.models.Cart || mongoose.model("Cart", cartSchema);
export default Cart;
