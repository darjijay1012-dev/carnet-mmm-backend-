import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./customers.controller.js";
import { listSchema, statusSchema } from "./customers.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/summary", requirePerms("customers:read"), ctl.summary);
router.get("/", requirePerms("customers:read"), validate({ query: listSchema }), ctl.list);
router.post("/export", requirePerms("customers:read"), ctl.exportCsv);
router.get("/:id", requirePerms("customers:read"), ctl.detail);
router.patch("/:id/status", requirePerms("customers:write"), validate({ body: statusSchema }), ctl.updateStatus);

export default router;
