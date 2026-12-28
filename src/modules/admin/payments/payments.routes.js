import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./payments.controller.js";
import { listSchema, refundSchema } from "./payments.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/summary", requirePerms("payments:read"), ctl.summary);
router.get("/method-breakdown", requirePerms("payments:read"), ctl.methodBreakdown);
router.get("/", requirePerms("payments:read"), validate({ query: listSchema }), ctl.list);
router.post("/export", requirePerms("payments:read"), validate({ body: listSchema }), ctl.exportCsv);
router.post("/:id/refund", requirePerms("payments:refund"), validate({ body: refundSchema }), ctl.refund);

export default router;
