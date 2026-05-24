import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./inbox.controller.js";
import { listSchema, quickReplySchema, quoteSchema, sendMessageSchema, statusSchema } from "./inbox.validation.js";

const router = Router();
router.use(requireAdmin);

router.get("/unread-count", requirePerms("inbox:read"), ctl.unreadCount);
router.get("/quick-replies", requirePerms("inbox:read"), ctl.listQuickReplies);
router.post("/quick-replies", requirePerms("inbox:write"), validate({ body: quickReplySchema }), ctl.createQuickReply);
router.get("/conversations", requirePerms("inbox:read"), validate({ query: listSchema }), ctl.list);
router.get("/conversations/:id", requirePerms("inbox:read"), ctl.detail);
router.post("/conversations/:id/messages", requirePerms("inbox:write"), validate({ body: sendMessageSchema }), ctl.sendMessage);
router.patch("/conversations/:id/status", requirePerms("inbox:write"), validate({ body: statusSchema }), ctl.updateStatus);
router.patch("/conversations/:id/read", requirePerms("inbox:write"), ctl.markRead);
router.post("/conversations/:id/quote", requirePerms("inbox:write"), validate({ body: quoteSchema }), ctl.createQuote);

export default router;
