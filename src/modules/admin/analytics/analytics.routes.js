import { Router } from "express";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./analytics.controller.js";

const router = Router();
router.use(requireAdmin, requirePerms("analytics:read"));

router.get("/kpis", ctl.kpis);
router.get("/daily-revenue", ctl.dailyRevenue);
router.get("/category-revenue", ctl.categoryRevenue);
router.get("/top-products", ctl.topProducts);
router.get("/prepaid-vs-cod", ctl.prepaidVsCod);
router.get("/customer-acquisition", ctl.customerAcquisition);
router.get("/new-vs-returning", ctl.newVsReturning);
router.post("/export", ctl.exportCsv);
router.post("/pdf", ctl.exportPdf);

export default router;
