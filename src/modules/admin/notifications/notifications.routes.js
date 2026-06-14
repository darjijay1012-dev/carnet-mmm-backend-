import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./notifications.controller.js";
import { listSchema, scheduleSchema, sendSchema } from "./notifications.validation.js";

const router = Router();
router.use(requireAdmin);

// In-app admin alert feed (top-bar bell). Available to every authenticated
// admin — no extra permission required, so sub-admins still see their alerts.
router.get("/feed", ctl.feed);
router.get("/feed/unread-count", ctl.feedUnreadCount);
router.post("/feed/read-all", ctl.feedMarkAllRead);
router.post("/feed/:id/read", ctl.feedMarkRead);

router.post("/send", requirePerms("notifications:send"), validate({ body: sendSchema }), ctl.send);
router.post("/schedule", requirePerms("notifications:send"), validate({ body: scheduleSchema }), ctl.schedule);
router.get("/history", requirePerms("notifications:read"), validate({ query: listSchema }), ctl.history);
router.get("/audience-count", requirePerms("notifications:read"), ctl.audienceCount);
router.get("/:id/stats", requirePerms("notifications:read"), ctl.stats);
router.get("/:id", requirePerms("notifications:read"), ctl.detail);
router.delete("/:id", requirePerms("notifications:send"), ctl.cancel);

export default router;
