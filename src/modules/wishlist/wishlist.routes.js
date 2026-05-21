import { Router } from "express";
import { z } from "zod";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import validate from "../../middlewares/validate.middleware.js";
import * as ctl from "./wishlist.controller.js";

const router = Router();
router.use(requireAuth);

const addSchema = z.object({ productId: z.string().trim().min(1) });

router.get("/", ctl.list);
router.post("/", validate({ body: addSchema }), ctl.add);
router.delete("/:productId", ctl.remove);
router.post("/move-all-to-cart", ctl.moveAll);

export default router;
