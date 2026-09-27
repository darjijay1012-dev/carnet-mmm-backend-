import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { imageUpload } from "../../../middlewares/upload.middleware.js";
import { requireAdmin, requireAnyPerm } from "../admin.middleware.js";
import * as ctl from "./uploads.controller.js";
import { deleteByUrlSchema, presignSchema } from "./uploads.validation.js";

const router = Router();
router.use(requireAdmin);
// Uploading or deleting images is part of editing products, categories or
// banners, so any of those write permissions allows it.
router.use(requireAnyPerm("products:write", "categories:write", "banners:write"));

// 5 MB / single file, image MIME enforced inside imageUpload.
router.post("/", imageUpload({ maxSize: 5 * 1024 * 1024 }).single("file"), ctl.upload);

// Pre-signed PUT URL — browser uploads the file directly to S3 (no proxy through us).
router.post("/presigned-url", validate({ body: presignSchema }), ctl.presign);

// Delete an image by its public URL (admin stores URLs, not keys).
router.delete("/image", validate({ body: deleteByUrlSchema }), ctl.removeByUrl);

router.delete("/:publicId", ctl.remove);

export default router;
