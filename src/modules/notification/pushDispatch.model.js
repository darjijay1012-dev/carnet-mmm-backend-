import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * The dedupe ledger. Every marketing push writes a row here, and no push is
 * sent for a (userId, dedupeKey) pair that already has one.
 *
 * This is what keeps the cron jobs from becoming spam. `abandoned-cart` runs
 * every four hours against the same stale carts; without a ledger the same
 * customer would be pushed six times a day about the same cart until they
 * uninstalled. The dedupe key encodes the *thing* being announced — a cart
 * signature, a product id, a coupon code — plus whatever window the job wants,
 * so the job author chooses how often a given fact may be repeated.
 *
 * Also the source for the per-user daily frequency cap: counting today's rows
 * for a user is the same query.
 */
const pushDispatchSchema = new Schema(
  {
    userId: { type: String, required: true, index: true },
    campaignKey: { type: String, required: true, index: true },
    dedupeKey: { type: String, required: true },
    sentAt: { type: Date, default: () => new Date(), index: true },
    expiresAt: {
      type: Date,
      default: () => new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
      index: { expires: 0 },
    },
  },
  { versionKey: false },
);

// Unique so a concurrent second run of the same job loses the race rather than
// double-sending. Inserts are unordered, so the duplicate is skipped, not fatal.
pushDispatchSchema.index({ userId: 1, dedupeKey: 1 }, { unique: true });
// Backs the "how many has this user had today" cap.
pushDispatchSchema.index({ userId: 1, sentAt: -1 });

const PushDispatch =
  mongoose.models.PushDispatch || mongoose.model("PushDispatch", pushDispatchSchema);
export default PushDispatch;
