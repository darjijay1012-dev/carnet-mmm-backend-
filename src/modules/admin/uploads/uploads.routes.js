import { Router } from "express";
import { imageUpload } from "../../../middlewares/upload.middleware.js";
import { requireAdmin } from "../admin.middleware.js";
import * as ctl from "./uploads.controller.js";

const router = Router();
router.use(requireAdmin);

// 5 MB / single file, image MIME enforced inside imageUpload.
router.post("/", imageUpload({ maxSize: 5 * 1024 * 1024 }).single("file"), ctl.upload);
router.delete("/:publicId", ctl.remove);

export default router;
