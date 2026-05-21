import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import * as ctl from "./support.controller.js";
import { createTicketSchema, replySchema } from "./support.validation.js";

const router = Router();

router.get("/channels", ctl.channels);

router.use(requireAuth);
router.post("/tickets", validate({ body: createTicketSchema }), ctl.createTicket);
router.get("/tickets", ctl.listTickets);
router.get("/tickets/:id", ctl.getTicket);
router.post("/tickets/:id/messages", validate({ body: replySchema }), ctl.reply);

export default router;
