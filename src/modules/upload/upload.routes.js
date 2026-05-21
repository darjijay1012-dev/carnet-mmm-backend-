import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import { imageUpload } from "../../middlewares/upload.middleware.js";
import validate from "../../middlewares/validate.middleware.js";
import * as ctl from "./upload.controller.js";
import { presignSchema } from "./upload.validation.js";

const router = Router();
router.use(requireAuth);

router.post("/presign", validate({ body: presignSchema }), ctl.presign);
router.post(
  "/",
  imageUpload({ maxSize: 4 * 1024 * 1024 }).single("file"),
  ctl.direct,
);

export default router;
