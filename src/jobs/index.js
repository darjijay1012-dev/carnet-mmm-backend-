import { abandonedCart, cartPriceDrop } from "./cart.jobs.js";
import {
  backInStock,
  newArrivalsDigest,
  weeklyDealsDigest,
  wishlistPriceDrop,
} from "./catalog.jobs.js";
import { flashSaleAlert } from "./campaign.jobs.js";
import {
  couponExpiryReminder,
  deactivateExpiredCoupons,
  newCouponAnnounce,
} from "./coupon.jobs.js";
import {
  birthdayOffer,
  reorderReminder,
  reviewRequest,
  winBackInactive,
} from "./lifecycle.jobs.js";
import {
  dailySalesDigest,
  expireStalePayments,
  lowStockScan,
  newOrderAlerts,
  shiprocketTrackingSync,
  refundStatusSync,
  paymentRefundRecheck,
  pushTokenCleanup,
  scheduledPushDispatch,
} from "./ops.jobs.js";

/**
 * Every scheduled job in the system.
 *
 * A job is a plain object — `{ key, title, description, schedule, category,
 * defaultEnabled, handler }` — and nothing about scheduling, logging, overlap
 * or error handling lives inside it. scheduler.service.js supplies all of that,
 * so adding a job means writing a query and a message, and registering it here.
 *
 * `category` groups the rows in the admin Automation tab:
 *   offers      – marketing pushes to customers
 *   lifecycle   – re-engagement tied to a customer's own history
 *   operations  – keeps the admin panel current
 *   maintenance – housekeeping with no customer-visible output
 */
const JOBS = [
  // Offers & deals
  abandonedCart,
  cartPriceDrop,
  wishlistPriceDrop,
  backInStock,
  newArrivalsDigest,
  weeklyDealsDigest,
  newCouponAnnounce,
  couponExpiryReminder,
  flashSaleAlert,

  // Lifecycle
  winBackInactive,
  birthdayOffer,
  reorderReminder,
  reviewRequest,

  // Operations
  scheduledPushDispatch,
  newOrderAlerts,
  shiprocketTrackingSync,
  refundStatusSync,
  paymentRefundRecheck,
  lowStockScan,
  dailySalesDigest,

  // Maintenance
  expireStalePayments,
  deactivateExpiredCoupons,
  pushTokenCleanup,
];

const seen = new Set();
for (const j of JOBS) {
  if (seen.has(j.key)) throw new Error(`Duplicate job key: ${j.key}`);
  seen.add(j.key);
}

export default JOBS;
export const jobByKey = (key) => JOBS.find((j) => j.key === key) ?? null;
