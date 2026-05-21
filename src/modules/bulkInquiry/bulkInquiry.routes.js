import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { optionalAuth, requireAuth } from "../../middlewares/auth.middleware.js";
import * as ctl from "./bulkInquiry.controller.js";
import { inquirySchema } from "./bulkInquiry.validation.js";

const router = Router();

router.post("/", optionalAuth, validate({ body: inquirySchema }), ctl.submit);
router.get("/me", requireAuth, ctl.myInquiries);

export default router;
