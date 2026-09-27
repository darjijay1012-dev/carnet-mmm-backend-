import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./returns.controller.js";
import {
  approveSchema,
  listSchema,
  pickupSchema,
  receivedSchema,
  refundSchema,
  rejectSchema,
} from "./returns.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/summary", requirePerms("returns:read"), ctl.summary);
router.get("/", requirePerms("returns:read"), validate({ query: listSchema }), ctl.list);
router.patch("/:id/approve", requirePerms("returns:write"), validate({ body: approveSchema }), ctl.approve);
router.patch("/:id/reject", requirePerms("returns:write"), validate({ body: rejectSchema }), ctl.reject);
router.post("/:id/refund", requirePerms("returns:write"), validate({ body: refundSchema }), ctl.refund);
router.patch("/:id/complete", requirePerms("returns:write"), ctl.complete);
router.get("/:id", requirePerms("returns:read"), ctl.getById);
router.post("/:id/pickup", requirePerms("returns:write"), validate({ body: pickupSchema }), ctl.pickup);
router.patch("/:id/picked", requirePerms("returns:write"), ctl.picked);
router.patch("/:id/received", requirePerms("returns:write"), validate({ body: receivedSchema }), ctl.received);
router.patch("/:id/restock", requirePerms("returns:write"), ctl.restock);
router.post("/:id/refund-status", requirePerms("returns:write"), ctl.refundStatus);

export default router;
