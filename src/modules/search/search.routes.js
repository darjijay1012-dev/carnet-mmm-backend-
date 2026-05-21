import { Router } from "express";
import { requireAuth, optionalAuth } from "../../middlewares/auth.middleware.js";
import { searchSuggestLimiter } from "../../middlewares/rateLimit.middleware.js";
import * as ctl from "./search.controller.js";

const router = Router();

router.get("/suggestions", searchSuggestLimiter, optionalAuth, ctl.suggest);
router.get("/trending", ctl.trending);
router.get("/recent", requireAuth, ctl.recent);
router.delete("/recent", requireAuth, ctl.clear);

export default router;
