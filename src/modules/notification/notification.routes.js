import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import validate from "../../middlewares/validate.middleware.js";
import * as ctl from "./notification.controller.js";

const router = Router();
router.use(requireAuth);

router.get("/", validate({ query: ctl.querySchema }), ctl.list);
router.post("/:id/read", ctl.markRead);
router.post("/mark-all-read", ctl.markAllRead);

export default router;
