import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms, requireSuperAdmin } from "../admin.middleware.js";
import * as ctl from "./adminUsers.controller.js";
import { createSchema, listSchema, statusSchema, updateSchema } from "./adminUsers.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/permissions", requirePerms("admin-users:read"), ctl.permissions);
router.get("/", requirePerms("admin-users:read"), validate({ query: listSchema }), ctl.list);
router.post("/", requireSuperAdmin, validate({ body: createSchema }), ctl.create);
router.patch("/:id/status", requireSuperAdmin, validate({ body: statusSchema }), ctl.setStatus);
router.post("/:id/resend-invitation", requireSuperAdmin, ctl.resendInvitation);
router.patch("/:id", requireSuperAdmin, validate({ body: updateSchema }), ctl.update);
router.delete("/:id", requireSuperAdmin, ctl.remove);

export default router;
