import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import validate from "../../middlewares/validate.middleware.js";
import * as ctl from "./order.controller.js";
import { quoteSchema } from "./order.validation.js";

const router = Router();
router.use(requireAuth);

router.post("/quote", validate({ body: quoteSchema }), ctl.quote);

export default router;
