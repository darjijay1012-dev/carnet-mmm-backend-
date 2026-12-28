import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * An online payment that has been started but not completed.
 *
 * This is NOT an order. The order document is only created once Razorpay
 * confirms the money (completeCheckout in checkout.service.js), so a customer
 * who opens the payment page and backs out leaves nothing in `orders`: not in
 * their history, not in the admin panel, not in any report. Their cart is not
 * touched until then either.
 *
 *   open       the payment page is (or was) showing; stock is set aside
 *   released   cancelled or timed out; the stock is back on the shelf
 *   completed  paid; the order with the same `_id` exists
 *
 * A released checkout is kept for a while because a bank can still report the
 * payment as successful minutes or hours later (UPI does). The customer has
 * then been charged and must get their order, and this is what it is built
 * from. `purgeAt` clears it out afterwards.
 */
const checkoutSchema = new Schema(
  {
    // Becomes the order's `_id`, so ids handed to the app never change.
    _id: { type: String, required: true },
    userId: { type: String, required: true },
    status: { type: String, enum: ["open", "released", "completed"], default: "open" },
    razorpayOrderId: { type: String, required: true },
    // Razorpay reported an attempt as failed; the customer may still retry.
    paymentFailed: { type: Boolean, default: false },
    // The complete order as priced and validated at checkout.
    order: { type: Schema.Types.Mixed, required: true },
    coupon: {
      type: new Schema({ couponId: String, code: String, discount: Number }, { _id: false }),
      default: null,
    },
    releasedAt: { type: Date, default: null },
    releaseReason: { type: String, default: null },
    completedAt: { type: Date, default: null },
    purgeAt: { type: Date, default: null },
  },
  { timestamps: true, versionKey: false, minimize: false },
);

checkoutSchema.index({ razorpayOrderId: 1 }, { unique: true });
checkoutSchema.index({ userId: 1, status: 1 });
checkoutSchema.index({ status: 1, createdAt: 1 });
// MongoDB deletes a document once its `purgeAt` passes; null is never deleted.
checkoutSchema.index({ purgeAt: 1 }, { expireAfterSeconds: 0 });

const Checkout = mongoose.models.Checkout || mongoose.model("Checkout", checkoutSchema);
export default Checkout;
