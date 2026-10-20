import crypto from "node:crypto";
import path from "node:path";
import ApiError from "../../../utils/ApiError.js";
import { deleteObject, presignPut, uploadBuffer } from "../../../services/s3.service.js";
import { writeAudit } from "../models/auditLog.model.js";

const ALLOWED_EXTS = new Set(["jpg", "jpeg", "png", "webp"]);

// products/<productId>/<timestamp>-<sanitized-name>.<ext>
const sanitizeName = (name) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9.\-_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 80) || "image";

const VALID_PURPOSES = new Set([
  "product-image",
  "banner",
  "notification-image",
  "category-icon",
  "review-attachment",
  "return-proof",
  "avatar",
]);

// Older admin builds (and hand-rolled callers) send a `folder` name instead of
// a purpose. Map the folder names we ever shipped onto their purpose so an
// upload from one of those clients is not rejected as a VALIDATION_ERROR.
const FOLDER_ALIASES = {
  products: "product-image",
  "product-images": "product-image",
  banners: "banner",
  categories: "category-icon",
  "category-icons": "category-icon",
  notifications: "notification-image",
  reviews: "review-attachment",
  returns: "return-proof",
  avatars: "avatar",
};

export const normalizePurpose = (raw) => {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (VALID_PURPOSES.has(value)) return value;
  return FOLDER_ALIASES[value] ?? value;
};

const extFor = (mime) => ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" })[mime] ?? "bin";

export const upload = async ({ file, purpose: rawPurpose }, req) => {
  if (!file?.buffer) throw ApiError.badRequest("VALIDATION_ERROR", "file is required", { field: "file" });
  const purpose = normalizePurpose(rawPurpose);
  if (!VALID_PURPOSES.has(purpose)) {
    throw ApiError.badRequest("VALIDATION_ERROR", `purpose must be one of ${[...VALID_PURPOSES].join(", ")}`, {
      field: "purpose",
    });
  }
  const publicId = crypto.randomBytes(16).toString("hex");
  const key = `${purpose}/${publicId}.${extFor(file.mimetype)}`;
  const result = await uploadBuffer({ key, body: file.buffer, contentType: file.mimetype });
  await writeAudit({ req, action: "upload.create", resource: "upload", resourceId: publicId, meta: { purpose, key } });
  return {
    url: result.url,
    publicId,
    key,
    width: null,
    height: null,
    sizeBytes: file.size,
    mime: file.mimetype,
    purpose,
  };
};

export const remove = async (publicId, req) => {
  // We don't track uploads server-side beyond audit; the publicId encodes the key prefix.
  // Without that record we attempt deletion across all known prefixes.
  const purposes = [...VALID_PURPOSES];
  const exts = ["jpg", "png", "webp"];
  let removed = false;
  for (const p of purposes) {
    for (const e of exts) {
      // eslint-disable-next-line no-await-in-loop
      try {
        await deleteObject(path.posix.join(p, `${publicId}.${e}`));
        removed = true;
      } catch {
        // ignore
      }
    }
  }
  await writeAudit({ req, action: "upload.delete", resource: "upload", resourceId: publicId });
  return { deleted: removed };
};

// Mint a short-lived pre-signed PUT URL so the admin browser can upload a product
// image directly to S3. Returns { uploadUrl, publicUrl } — the file never touches
// the backend.
export const presign = async ({ fileName, fileType, productId }, req) => {
  if (!fileType?.startsWith("image/")) {
    throw ApiError.badRequest("VALIDATION_ERROR", "fileType must be an image/* MIME type", {
      field: "fileType",
    });
  }
  const ext = path.extname(fileName).slice(1).toLowerCase();
  if (!ALLOWED_EXTS.has(ext)) {
    throw ApiError.badRequest(
      "VALIDATION_ERROR",
      `file extension must be one of ${[...ALLOWED_EXTS].join(", ")}`,
      { field: "fileName" },
    );
  }
  const key = `products/${productId}/${Date.now()}-${sanitizeName(fileName)}`;
  const result = await presignPut({ key, contentType: fileType, expiresIn: 300 });
  await writeAudit({
    req,
    action: "upload.presign",
    resource: "upload",
    resourceId: key,
    meta: { productId, fileType },
  });
  return { uploadUrl: result.uploadUrl, publicUrl: result.publicUrl };
};

// Delete an object given its public URL (CDN or direct S3). The S3 key is the URL
// path minus the leading slash.
export const removeByUrl = async (imageUrl, req) => {
  let key;
  try {
    key = decodeURIComponent(new URL(imageUrl).pathname.replace(/^\/+/, ""));
  } catch {
    throw ApiError.badRequest("VALIDATION_ERROR", "imageUrl is not a valid URL", { field: "imageUrl" });
  }
  if (!key) throw ApiError.badRequest("VALIDATION_ERROR", "could not parse S3 key from imageUrl", { field: "imageUrl" });
  await deleteObject(key);
  await writeAudit({ req, action: "upload.delete", resource: "upload", resourceId: key });
  return { deleted: true, key };
};
