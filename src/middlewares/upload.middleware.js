import multer from "multer";
import ApiError from "../utils/ApiError.js";

const ALLOWED_IMAGE_MIME = new Set(["image/jpeg", "image/png", "image/webp"]);

const fileFilter = (allowed) => (_req, file, cb) => {
  if (allowed.has(file.mimetype)) cb(null, true);
  else cb(ApiError.badRequest("UNSUPPORTED_MEDIA_TYPE", `Unsupported file type: ${file.mimetype}`));
};

export const imageUpload = (opts = {}) =>
  multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: opts.maxSize ?? 4 * 1024 * 1024, // 4 MB default
      files: opts.maxFiles ?? 1,
    },
    fileFilter: fileFilter(opts.allowed ?? ALLOWED_IMAGE_MIME),
  });
