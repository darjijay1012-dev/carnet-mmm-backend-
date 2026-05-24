import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./cod.controller.js";
import { confirmSchema, listSchema, reconcileSchema } from "./cod.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/orders", requirePerms("cod:read"), validate({ query: listSchema }), ctl.list);
router.get("/summary", requirePerms("cod:read"), ctl.summary);
router.post("/reconcile", requirePerms("cod:write"), validate({ body: reconcileSchema }), ctl.reconcile);
router.post("/export", requirePerms("cod:read"), ctl.exportCsv);
router.patch("/:orderId/confirm-collection", requirePerms("cod:write"), validate({ body: confirmSchema }), ctl.confirm);
router.patch("/:orderId/retry", requirePerms("cod:write"), ctl.retry);

export default router;
