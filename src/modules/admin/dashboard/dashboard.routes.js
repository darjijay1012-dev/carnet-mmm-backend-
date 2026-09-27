import { Router } from "express";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./dashboard.controller.js";

const router = Router();
router.use(requireAdmin);
// Revenue and order data: not every role should see it.
router.use(requirePerms("dashboard:read"));

router.get("/stats", ctl.stats);
router.get("/revenue-chart", ctl.revenueChart);
router.get("/category-orders", ctl.categoryOrders);
router.get("/recent-orders", ctl.recentOrders);
router.get("/top-products", ctl.topProducts);

export default router;
