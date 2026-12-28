import { Router } from "express";
import ApiError from "../../utils/ApiError.js";
import authRoutes from "./auth/auth.routes.js";
import dashboardRoutes from "./dashboard/dashboard.routes.js";
import ordersRoutes from "./orders/orders.routes.js";
import bulkOrdersRoutes from "./bulkOrders/bulkOrders.routes.js";
import productsRoutes from "./products/products.routes.js";
import categoriesRoutes from "./categories/categories.routes.js";
import inventoryRoutes from "./inventory/inventory.routes.js";
import customersRoutes from "./customers/customers.routes.js";
import analyticsRoutes from "./analytics/analytics.routes.js";
import couponsRoutes from "./coupons/coupons.routes.js";
import paymentsRoutes from "./payments/payments.routes.js";
import codRoutes from "./cod/cod.routes.js";
import reviewsRoutes from "./reviews/reviews.routes.js";
import inboxRoutes from "./inbox/inbox.routes.js";
import notificationsRoutes from "./notifications/notifications.routes.js";
import appLookRoutes from "./appLook/appLook.routes.js";
import bannersRoutes from "./banners/banners.routes.js";
import deliveryRoutes from "./delivery/delivery.routes.js";
import returnsRoutes from "./returns/returns.routes.js";
import zonesRoutes from "./zones/zones.routes.js";
import adminUsersRoutes from "./adminUsers/adminUsers.routes.js";
import settingsRoutes from "./settings/settings.routes.js";
import automationRoutes from "./automation/automation.routes.js";
import uploadsRoutes from "./uploads/uploads.routes.js";
import testModeRoutes from "./testMode/testMode.routes.js";
import adminErrorHandler from "./admin.error.js";

const router = Router();

router.use("/auth", authRoutes);
router.use("/dashboard", dashboardRoutes);
router.use("/orders", ordersRoutes);
router.use("/bulk-orders", bulkOrdersRoutes);
router.use("/products", productsRoutes);
router.use("/categories", categoriesRoutes);
router.use("/inventory", inventoryRoutes);
router.use("/customers", customersRoutes);
router.use("/analytics", analyticsRoutes);
router.use("/coupons", couponsRoutes);
router.use("/payments", paymentsRoutes);
router.use("/cod", codRoutes);
router.use("/reviews", reviewsRoutes);
router.use("/inbox", inboxRoutes);
router.use("/notifications", notificationsRoutes);
router.use("/banners", bannersRoutes);
router.use("/app-look", appLookRoutes);
router.use("/delivery", deliveryRoutes);
router.use("/returns", returnsRoutes);
router.use("/zones", zonesRoutes);
router.use("/admin-users", adminUsersRoutes);
router.use("/settings", settingsRoutes);
router.use("/automation", automationRoutes);
router.use("/uploads", uploadsRoutes);
router.use("/test-mode", testModeRoutes);

// 404 fallback inside admin namespace. Must be an ApiError so adminErrorHandler
// recognises it as a 404 — a plain Error falls through to a misleading 500.
router.use((req, _res, next) => {
  next(ApiError.notFound("NOT_FOUND", `Admin endpoint not found: ${req.method} ${req.originalUrl}`));
});

router.use(adminErrorHandler);

export default router;
