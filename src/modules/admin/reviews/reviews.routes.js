import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./reviews.controller.js";
import { flagSchema, listSchema, rejectSchema, replySchema } from "./reviews.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/summary", requirePerms("reviews:read"), ctl.summary);
router.get("/", requirePerms("reviews:read"), validate({ query: listSchema }), ctl.list);
router.patch("/:id/approve", requirePerms("reviews:moderate"), ctl.approve);
router.patch("/:id/reject", requirePerms("reviews:moderate"), validate({ body: rejectSchema }), ctl.reject);
router.patch("/:id/flag", requirePerms("reviews:moderate"), validate({ body: flagSchema }), ctl.flag);
router.post("/:id/reply", requirePerms("reviews:moderate"), validate({ body: replySchema }), ctl.reply);
router.delete("/:id", requirePerms("reviews:moderate"), ctl.remove);

export default router;
