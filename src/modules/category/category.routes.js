import { Router } from "express";
import * as ctl from "./category.controller.js";

const router = Router();

router.get("/", ctl.list);
router.get("/:slug", ctl.getBySlug);

export default router;
