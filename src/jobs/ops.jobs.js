import mongoose from "mongoose";
import logger from "../config/logger.js";
import Order, { Refund } from "../modules/order/order.model.js";
import Checkout from "../modules/order/checkout.model.js";
import { checkoutAsOrder, releaseCheckout } from "../modules/order/checkout.service.js";
import Product from "../modules/product/product.model.js";
import User from "../modules/user/user.model.js";
import Settings from "../modules/admin/models/settings.model.js";
import {
  createAdminNotification,
  dispatchDuePushNotifications,
} from "../modules/admin/notifications/notifications.service.js";
import { sendMail } from "../services/mail.service.js";
import { dailySalesDigest as digestTemplate } from "../services/emailTemplates.js";
import { getStoreSettings } from "../modules/admin/settings/storeSettings.js";
import { lowStockAlert } from "../services/emailTemplates.js";
import { syncTracking } from "../modules/order/shipping.service.js";
import {
  refreshBankReference,
  syncPendingRefunds,
  syncReturnTracking,
} from "../modules/order/returnFlow.service.js";
import { reconcileWithGateway, restockOrder } from "../modules/payment/payment.service.js";
import { releaseCouponUsage } from "../modules/coupon/coupon.service.js";

const t = (op) => mongoose.trusted(op);
const MS_MIN = 60 * 1000;
const INR = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;

// Only alert on orders placed after boot, so a restart doesn't replay the whole
// order history into the admin bell.
let lastOrderCheck = new Date();

/** Deliver admin-composed pushes whose scheduled time has arrived. */
export const scheduledPushDispatch = {
  key: "scheduled-push-dispatch",
  title: "Dispatch scheduled pushes",
  description: "Delivers admin-composed notifications at their scheduled time.",
  schedule: "* * * * *",
  category: "operations",
  defaultEnabled: true,
  async handler() {
    const dispatched = await dispatchDuePushNotifications();
    return { affected: dispatched };
  },
};

/** Raise an admin bell alert for each newly placed order. */
export const newOrderAlerts = {
  key: "new-order-alerts",
  title: "New order alerts",
  description: "Raises an admin notification for every newly placed order.",
  schedule: "* * * * *",
  category: "operations",
  defaultEnabled: true,
  async handler() {
    const since = lastOrderCheck;
    const now = new Date();
    const orders = await Order.find({
      placedAt: t({ $gt: since, $lte: now }),
      status: t({ $ne: "pending_payment" }),
    })
      .sort({ placedAt: 1 })
      .limit(50)
      .lean();

    for (const o of orders) {
      await createAdminNotification({
        type: "order",
        title: `New order ${o.orderNumber ?? o._id}`,
        message: `${o.address?.name ?? "Customer"} · ${INR(o.total)} · ${(o.items ?? []).length} item(s)`,
        link: `/orders/${o.orderNumber ?? o._id}`,
        severity: "info",
        dedupeKey: `order-${o._id}`,
        meta: { orderId: o._id, total: o.total },
      });
    }
    lastOrderCheck = now;
    return { affected: orders.length };
  },
};

/** Pull Shiprocket tracking into order status (Settings → Shipping). */
export const shiprocketTrackingSync = {
  key: "shiprocket-tracking-sync",
  title: "Shiprocket tracking sync",
  description:
    "Moves orders to Shipped / Out for Delivery / Delivered, and returns to Picked Up / Item Received, from Shiprocket tracking and notifies the customer.",
  schedule: "*/30 * * * *",
  category: "operations",
  defaultEnabled: true,
  async handler() {
    const { shipping } = await getStoreSettings();
    if (!shipping.shiprocketEnabled || !shipping.autoSyncTracking) return { affected: 0, skipped: "disabled in settings" };
    const r = await syncTracking();
    const rr = await syncReturnTracking();
    return {
      affected: r.updated + rr.updated,
      synced: r.synced,
      returnsSynced: rr.synced,
      errors: r.errors.length + rr.errors.length,
    };
  },
};

/** Settle Razorpay refunds whose webhook never arrived. */
export const refundStatusSync = {
  key: "refund-status-sync",
  title: "Refund status sync",
  description: "Checks pending Razorpay refunds and marks returns Refunded (or flags failures) when the webhook was missed.",
  schedule: "*/20 * * * *",
  category: "operations",
  defaultEnabled: true,
  async handler() {
    const r = await syncPendingRefunds();
    return { affected: r.settled, checked: r.checked, errors: r.errors.length };
  },
};

/** Flag products at or below their low-stock threshold. */
export const lowStockScan = {
  key: "low-stock-scan",
  title: "Low stock scan",
  description: "Alerts the admin when a product hits its low-stock threshold.",
  schedule: "*/15 * * * *",
  category: "operations",
  defaultEnabled: true,
  async handler() {
    const low = await Product.find({
      isActive: true,
      $expr: { $lte: ["$stock", { $ifNull: ["$lowStockThreshold", 5] }] },
    })
      .select("name stock lowStockThreshold")
      .limit(100)
      .lean();

    // Deduped per product per calendar day so the bell isn't refilled each tick.
    const day = new Date().toISOString().slice(0, 10);
    let raised = 0;
    const newlyRaised = [];
    for (const p of low) {
      const isOut = (p.stock ?? 0) <= 0;
      const created = await createAdminNotification({
        type: "low_stock",
        title: isOut ? `Out of stock: ${p.name}` : `Low stock: ${p.name}`,
        message: isOut
          ? "This product is out of stock — restock to keep it sellable."
          : `Only ${p.stock} left (threshold ${p.lowStockThreshold ?? 5}).`,
        link: "/inventory",
        severity: isOut ? "error" : "warning",
        dedupeKey: `low-stock-${p._id}-${day}`,
        meta: { productId: p._id, stock: p.stock },
      });
      if (created) {
        raised += 1;
        newlyRaised.push(p);
      }
    }

    // Settings → Notifications → "Low stock alert email". Same dedupe as the
    // bell: a product is emailed at most once per day.
    if (newlyRaised.length) {
      const { notifications, general } = await getStoreSettings();
      if (notifications.lowStockAlertEmail && general.storeEmail) {
        await sendMail({ to: general.storeEmail, ...lowStockAlert({ products: newlyRaised }) });
      }
    }
    return { affected: raised };
  },
};

/**
 * Give up online payments that were started and never completed, and put the
 * stock back.
 *
 * Without this, an abandoned Razorpay checkout holds its items out of the
 * sellable pool indefinitely — the stock is set aside when the payment page
 * opens, and an app that is closed there never says so. No order exists for
 * these; the second half handles unpaid orders from before that was so.
 */
export const expireStalePayments = {
  key: "expire-stale-payments",
  title: "Expire stale payments",
  description: "Gives up online payments not completed within 30 minutes and puts their items back in stock.",
  schedule: "*/10 * * * *",
  category: "maintenance",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const minutes = params.minutes ?? 30;
    const cutoff = new Date(Date.now() - minutes * MS_MIN);
    let expired = 0;
    let recovered = 0;

    const open = await Checkout.find({ status: "open", createdAt: t({ $lt: cutoff }) }).limit(100).lean();
    for (const checkout of open) {
      // Same rules as below: a payment Razorpay did take is honoured, and when
      // Razorpay cannot be asked the checkout waits for the next run.
      const gateway = await reconcileWithGateway(checkoutAsOrder(checkout));
      if (gateway === "paid") recovered += 1;
      else if (gateway === "unpaid" && (await releaseCheckout(checkout._id))) expired += 1;
    }

    const stale = await Order.find({
      status: "pending_payment",
      placedAt: t({ $lt: cutoff }),
    })
      .limit(100)
      .lean();
    if (!open.length && !stale.length) return { affected: 0 };

    for (const order of stale) {
      // Paid at Razorpay but never confirmed (app closed before verify, webhook
      // missing): honour the payment instead of cancelling. When Razorpay
      // cannot be asked, leave the order for the next run rather than risk
      // cancelling one the customer paid for.
      const gateway = await reconcileWithGateway(order);
      if (gateway === "paid") {
        recovered += 1;
        continue;
      }
      if (gateway === "unknown") continue;


      // Claim the order first with a conditional update, and only restock if
      // the claim succeeded. The previous restock-then-update order double-
      // counted stock whenever a payment was captured in between: the items
      // went back on the shelf for an order that then turned out to be paid.
      const claimed = await Order.findOneAndUpdate(
        { _id: order._id, status: "pending_payment", "payment.status": t({ $nin: ["paid", "refunded"] }) },
        {
          $set: {
            status: "cancelled",
            cancelReason: "Payment not completed",
            "payment.status": "cancelled",
          },
          $push: {
            timeline: { code: "cancelled", label: "Cancelled — payment not completed", at: new Date(), done: true },
          },
        },
        { new: true },
      );
      if (!claimed) continue;
      await restockOrder(claimed);
      // The coupon was never really spent — let the customer use it again.
      await releaseCouponUsage(claimed._id).catch(() => {});
      expired += 1;
    }
    logger.info({ count: expired, recovered }, "Expired stale unpaid checkouts.");
    return { affected: expired, recovered };
  },
};

/**
 * Drop device tokens FCM has rejected. A token stays on the user document
 * forever once the app is uninstalled, so every broadcast keeps paying to send
 * to addresses that can never receive.
 */
export const pushTokenCleanup = {
  key: "push-token-cleanup",
  title: "Push token cleanup",
  description: "Removes device tokens that FCM reported as unregistered or invalid.",
  schedule: "0 3 * * 0",
  category: "maintenance",
  defaultEnabled: true,
  async handler({ params = {} }) {
    const maxAgeDays = params.maxAgeDays ?? 270;
    const cutoff = new Date(Date.now() - maxAgeDays * 24 * 60 * 60 * 1000);
    // Age-based pruning only. Removing tokens on a specific FCM failure code
    // needs sendPush to report per-token results, which it does not yet — it
    // returns aggregate counts. Until then, a token untouched for nine months
    // is the best available signal that the install is gone.
    const res = await User.updateMany(
      { "pushTokens.addedAt": t({ $lt: cutoff }) },
      { $pull: { pushTokens: { addedAt: t({ $lt: cutoff }) } } },
    );
    return { affected: res.modifiedCount ?? 0 };
  },
};

/** Email the store owner a summary of the day's trading. */
export const dailySalesDigest = {
  key: "daily-sales-digest",
  title: "Daily sales digest email",
  description: "Emails the day's order and revenue totals to the store email address.",
  schedule: "30 21 * * *",
  category: "operations",
  defaultEnabled: true,
  async handler() {
    const start = new Date();
    start.setHours(0, 0, 0, 0);
    const end = new Date(start.getTime() + 24 * 60 * MS_MIN);

    const [totals, pending, top] = await Promise.all([
      Order.aggregate([
        { $match: { placedAt: { $gte: start, $lt: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
        { $group: { _id: null, orders: { $sum: 1 }, revenue: { $sum: "$total" } } },
      ]),
      Order.countDocuments({ status: t({ $in: ["placed", "confirmed"] }) }),
      Order.aggregate([
        { $match: { placedAt: { $gte: start, $lt: end }, status: { $ne: "cancelled" }, isTest: { $ne: true } } },
        { $unwind: "$items" },
        { $group: { _id: "$items.name", qty: { $sum: "$items.qty" } } },
        { $sort: { qty: -1 } },
        { $limit: 5 },
      ]),
    ]);

    const settings = await Settings.findById("GLOBAL").lean();
    const to = settings?.general?.storeEmail;
    if (!to) return { affected: 0, detail: { skipped: "no storeEmail configured" } };

    const t0 = totals[0] ?? { orders: 0, revenue: 0 };
    await sendMail({
      to,
      ...digestTemplate({
        date: start.toLocaleDateString("en-IN", { day: "numeric", month: "long", year: "numeric" }),
        orders: t0.orders,
        revenue: t0.revenue,
        pending,
        topProducts: top.map((p) => ({ name: p._id, qty: p.qty })),
      }),
    });
    return { affected: 1, detail: { orders: t0.orders, revenue: t0.revenue } };
  },
};

/**
 * Hourly safety net against Razorpay, on top of the webhooks and the 20-minute
 * refund sync:
 *
 *  1. Every refund still "pending" (Refund initiated) is re-checked with
 *     Razorpay, whatever its age, and moved to processed / failed from
 *     Razorpay's answer — the app only ever shows what Razorpay reports.
 *  2. Processed refunds from the last 10 days that still lack a bank reference
 *     (RRN/ARN) are asked again, since Razorpay often adds it later.
 *  3. Online payments started more than 15 minutes ago and still unconfirmed
 *     are reconciled: a payment Razorpay captured is honoured (order placed).
 *     So are checkouts given up in the last 3 hours, because a bank can report
 *     success after the customer has backed out, and with no webhook this is
 *     the only thing that would notice they were charged.
 *     This job NEVER cancels anything — an unpaid checkout is left for the
 *     30-minute expiry job, and when Razorpay can't be reached nothing changes.
 */
export const paymentRefundRecheck = {
  key: "payment-refund-recheck",
  title: "Hourly payment & refund re-check",
  description:
    "Re-checks every pending Razorpay refund and fills in bank references, and places the order for any online payment Razorpay captured but the app never confirmed. Never cancels.",
  schedule: "0 * * * *",
  category: "operations",
  defaultEnabled: true,
  async handler({ params = {} } = {}) {
    const pendingMinutes = params.pendingPaymentMinutes ?? 15;

    const refunds = await syncPendingRefunds({ limit: params.refundLimit ?? 300, minAgeMs: 0 });

    let referencesFilled = 0;
    const refErrors = [];
    const unreferenced = await Refund.find({
      method: "razorpay",
      status: "processed",
      bankReference: null,
      providerRefundId: t({ $ne: null }),
      processedAt: t({ $gte: new Date(Date.now() - 10 * 24 * 60 * MS_MIN) }),
    })
      .sort({ processedAt: 1 })
      .limit(50);
    for (const r of unreferenced) {
      try {
        // eslint-disable-next-line no-await-in-loop
        const after = await refreshBankReference(r);
        if (after.bankReference) referencesFilled += 1;
      } catch (err) {
        refErrors.push({ id: r._id, message: err.message });
      }
    }

    const stuck = await Order.find({
      status: "pending_payment",
      "payment.method": "online",
      "payment.razorpayOrderId": t({ $ne: null }),
      placedAt: t({ $lt: new Date(Date.now() - pendingMinutes * MS_MIN) }),
    })
      .sort({ placedAt: 1 })
      .limit(params.orderLimit ?? 100)
      .lean();
    const unconfirmed = await Checkout.find({
      $or: [
        { status: "open", createdAt: t({ $lt: new Date(Date.now() - pendingMinutes * MS_MIN) }) },
        { status: "released", releasedAt: t({ $gte: new Date(Date.now() - 3 * 60 * MS_MIN) }) },
      ],
    })
      .sort({ createdAt: 1 })
      .limit(params.orderLimit ?? 100)
      .lean();
    stuck.push(...unconfirmed.map(checkoutAsOrder));

    const outcome = { paid: 0, unpaid: 0, unknown: 0 };
    for (const order of stuck) {
      // reconcileWithGateway never cancels: it returns "paid" (and marks the
      // order paid), "unpaid" or "unknown" (Razorpay unreachable).
      // eslint-disable-next-line no-await-in-loop
      const r = await reconcileWithGateway(order).catch(() => "unknown");
      outcome[r] = (outcome[r] ?? 0) + 1;
    }

    logger.info(
      { refundsChecked: refunds.checked, refundsSettled: refunds.settled, referencesFilled, ordersChecked: stuck.length, ...outcome },
      "Hourly payment & refund re-check done.",
    );
    return {
      affected: refunds.settled + outcome.paid + referencesFilled,
      refundsChecked: refunds.checked,
      refundsSettled: refunds.settled,
      referencesFilled,
      ordersChecked: stuck.length,
      ordersRecovered: outcome.paid,
      ordersUnreachable: outcome.unknown,
      errors: refunds.errors.length + refErrors.length,
    };
  },
};
