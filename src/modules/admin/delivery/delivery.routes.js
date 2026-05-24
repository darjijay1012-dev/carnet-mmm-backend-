import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./delivery.controller.js";
import { assignSchema, listSchema, trackingSchema } from "./delivery.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/orders", requirePerms("delivery:read"), validate({ query: listSchema }), ctl.list);
router.get("/agents", requirePerms("delivery:read"), ctl.agents);
router.post("/sync-shiprocket", requirePerms("delivery:write"), ctl.sync);
router.patch("/:orderId/tracking", requirePerms("delivery:write"), validate({ body: trackingSchema }), ctl.updateTracking);
router.patch("/:orderId/assign", requirePerms("delivery:write"), validate({ body: assignSchema }), ctl.assign);

export default router;
