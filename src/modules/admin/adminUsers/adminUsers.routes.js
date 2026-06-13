import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requireSuperAdmin } from "../admin.middleware.js";
import * as ctl from "./adminUsers.controller.js";
import { createSchema, listSchema, statusSchema, updateSchema } from "./adminUsers.validation.js";

const router = Router();
router.use(requireAdmin);
router.use(requireSuperAdmin);

router.get("/permissions", ctl.permissions);
router.get("/", validate({ query: listSchema }), ctl.list);
router.post("/", validate({ body: createSchema }), ctl.create);
router.patch("/:id/status", validate({ body: statusSchema }), ctl.setStatus);
router.post("/:id/resend-invitation", ctl.resendInvitation);
router.patch("/:id", validate({ body: updateSchema }), ctl.update);
router.delete("/:id", ctl.remove);

export default router;
