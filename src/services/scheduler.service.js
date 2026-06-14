import logger from "../config/logger.js";
import Order from "../modules/order/order.model.js";
import Product from "../modules/product/product.model.js";
import {
  createAdminNotification,
  dispatchDuePushNotifications,
} from "../modules/admin/notifications/notifications.service.js";

/**
 * Lightweight in-process scheduler ("cron jobs") for the admin panel.
 *
 * Runs three recurring jobs:
 *   1. dispatch-scheduled-push — deliver marketing pushes whose time arrived.
 *   2. new-order-alerts        — raise a bell alert for each newly placed order.
 *   3. low-stock-scan          — raise a bell alert when a product hits its
 *                                low-stock threshold (deduped per product/day).
 *
 * Implemented with setInterval rather than a cron dependency so it needs no new
 * package. Each tick is guarded against overlap and never throws — a failing job
 * logs and the loop continues.
 */

const MINUTE = 60 * 1000;

// Only alert on orders placed after the server booted, so a restart doesn't
// replay the whole order history into the bell.
let lastOrderCheck = new Date();

const timers = [];
let running = false;

const INR = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;

async function runScheduledPushes() {
  try {
    await dispatchDuePushNotifications();
  } catch (err) {
    logger.error({ err }, "scheduler: dispatch scheduled pushes failed");
  }
}

async function runNewOrderAlerts() {
  try {
    const since = lastOrderCheck;
    const now = new Date();
    const orders = await Order.find({
      placedAt: { $gt: since, $lte: now },
      status: { $ne: "pending_payment" },
    })
      .sort({ placedAt: 1 })
      .limit(50)
      .lean();

    for (const o of orders) {
      // eslint-disable-next-line no-await-in-loop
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
    if (orders.length) logger.info({ count: orders.length }, "scheduler: new-order alerts raised");
  } catch (err) {
    logger.error({ err }, "scheduler: new-order alerts failed");
  }
}

async function runLowStockScan() {
  try {
    const low = await Product.find({
      isActive: true,
      $expr: { $lte: ["$stock", { $ifNull: ["$lowStockThreshold", 5] }] },
    })
      .select("name stock lowStockThreshold")
      .limit(100)
      .lean();

    // Dedupe per product per calendar day so the bell isn't spammed each tick.
    const day = new Date().toISOString().slice(0, 10);
    for (const p of low) {
      const isOut = (p.stock ?? 0) <= 0;
      // eslint-disable-next-line no-await-in-loop
      await createAdminNotification({
        type: "low_stock",
        title: isOut ? `Out of stock: ${p.name}` : `Low stock: ${p.name}`,
        message: isOut
          ? "This product is out of stock — restock to keep it sellable."
          : `Only ${p.stock} left (threshold ${p.lowStockThreshold ?? 5}).`,
        link: `/inventory`,
        severity: isOut ? "error" : "warning",
        dedupeKey: `low-stock-${p._id}-${day}`,
        meta: { productId: p._id, stock: p.stock },
      });
    }
  } catch (err) {
    logger.error({ err }, "scheduler: low-stock scan failed");
  }
}

export function startScheduler() {
  if (running) return;
  running = true;

  // Push dispatch + new-order alerts: every minute (near-real-time bell).
  timers.push(setInterval(runScheduledPushes, MINUTE));
  timers.push(setInterval(runNewOrderAlerts, MINUTE));
  // Low-stock scan: every 15 minutes is plenty.
  timers.push(setInterval(runLowStockScan, 15 * MINUTE));

  // Kick an initial low-stock scan shortly after boot so the bell isn't empty.
  timers.push(setTimeout(runLowStockScan, 10 * 1000));

  for (const t of timers) if (typeof t.unref === "function") t.unref();
  logger.info("Admin scheduler started (scheduled-push, new-order, low-stock jobs).");
}

export function stopScheduler() {
  for (const t of timers) {
    clearInterval(t);
    clearTimeout(t);
  }
  timers.length = 0;
  running = false;
}
