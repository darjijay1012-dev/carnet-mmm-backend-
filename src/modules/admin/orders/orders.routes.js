import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import { invoiceLimiter } from "../../../middlewares/rateLimit.middleware.js";
import * as ctl from "./orders.controller.js";
import {
  bulkStatusSchema,
  cancelOrderSchema,
  exportSchema,
  internalNoteSchema,
  invoiceEmailSchema,
  shipmentActionSchema,
  listOrdersSchema,
  updateStatusSchema,
} from "./orders.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/counts", requirePerms("orders:read"), ctl.counts);
router.get("/", requirePerms("orders:read"), validate({ query: listOrdersSchema }), ctl.list);
router.post("/export", requirePerms("orders:export"), validate({ body: exportSchema }), ctl.exportCsv);
router.post("/bulk-status", requirePerms("orders:write"), validate({ body: bulkStatusSchema }), ctl.bulkStatus);
router.get("/:id", requirePerms("orders:read"), ctl.detail);
router.patch("/:id/status", requirePerms("orders:write"), validate({ body: updateStatusSchema }), ctl.updateStatus);
router.patch("/:id/internal-note", requirePerms("orders:write"), validate({ body: internalNoteSchema }), ctl.updateInternalNote);
router.get("/:id/invoice", requirePerms("orders:read"), invoiceLimiter, ctl.invoicePdf);
router.get("/:id/invoice/preview", requirePerms("orders:read"), invoiceLimiter, ctl.invoiceHtml);
router.post(
  "/:id/invoice/email",
  requirePerms("orders:write"),
  invoiceLimiter,
  validate({ body: invoiceEmailSchema }),
  ctl.invoiceEmail,
);
router.post("/:id/shipment", requirePerms("orders:write"), validate({ body: shipmentActionSchema }), ctl.shipmentAction);
router.post("/:id/cancel", requirePerms("orders:write"), validate({ body: cancelOrderSchema }), ctl.cancel);
router.post("/:id/retry-refund", requirePerms("orders:write"), ctl.retryRefund);

export default router;
