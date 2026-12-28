import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./banners.controller.js";
import { createSchema, listSchema, reorderSchema, toggleSchema, updateSchema, useSchema } from "./banners.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/", requirePerms("banners:read"), validate({ query: listSchema }), ctl.list);
router.post("/", requirePerms("banners:write"), validate({ body: createSchema }), ctl.create);
router.post("/use", requirePerms("banners:write"), validate({ body: useSchema }), ctl.use);
router.patch("/reorder", requirePerms("banners:write"), validate({ body: reorderSchema }), ctl.reorder);
router.patch("/:id/toggle", requirePerms("banners:write"), validate({ body: toggleSchema }), ctl.toggle);
router.patch("/:id", requirePerms("banners:write"), validate({ body: updateSchema }), ctl.update);
router.delete("/:id", requirePerms("banners:write"), ctl.remove);

export default router;
