import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./orders.controller.js";
import {
  bulkStatusSchema,
  cancelOrderSchema,
  exportSchema,
  internalNoteSchema,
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
router.post("/:id/cancel", requirePerms("orders:write"), validate({ body: cancelOrderSchema }), ctl.cancel);

export default router;
