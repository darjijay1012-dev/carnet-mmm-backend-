import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./coupons.controller.js";
import { createSchema, listSchema, toggleSchema, updateSchema } from "./coupons.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/counts", requirePerms("coupons:read"), ctl.counts);
router.get("/validate", requirePerms("coupons:read"), ctl.validateCode);
router.get("/", requirePerms("coupons:read"), validate({ query: listSchema }), ctl.list);
router.post("/", requirePerms("coupons:write"), validate({ body: createSchema }), ctl.create);
router.get("/:id/analytics", requirePerms("coupons:read"), ctl.analytics);
router.post("/:id/duplicate", requirePerms("coupons:write"), ctl.duplicate);
router.patch("/:id/toggle", requirePerms("coupons:write"), validate({ body: toggleSchema }), ctl.toggle);
router.patch("/:id", requirePerms("coupons:write"), validate({ body: updateSchema }), ctl.update);
router.delete("/:id", requirePerms("coupons:write"), ctl.remove);

export default router;
