import crypto from "node:crypto";
import path from "node:path";
import ApiError from "../../../utils/ApiError.js";
import { isProd } from "../../../config/env.js";
import logger from "../../../config/logger.js";
import { deleteObject, isStorageConfigured, presignPut, uploadBuffer } from "../../../services/s3.service.js";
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

/**
 * Without storage credentials s3.service hands back a placeholder
 * `https://example.invalid/...` URL. That keeps local development moving, but
 * in production it meant "upload succeeded" followed by a product whose image
 * never loads. Refuse up front with a message that names the fix.
 */
const assertStorageReady = () => {
  if (isProd && !isStorageConfigured()) {
    throw new ApiError(
      503,
      "STORAGE_NOT_CONFIGURED",
      "Image storage isn't set up on the server. Set AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY and S3_BUCKET on the backend.",
    );
  }
};

/** S3 SDK errors (bad keys, missing bucket, no permission) → a readable 502. */
const storageError = (e, action) => {
  const code = e?.name || e?.Code || "StorageError";
  logger.error({ err: e, code }, `S3 ${action} failed`);
  const hint =
    {
      NoSuchBucket: "the bucket in S3_BUCKET doesn't exist",
      AccessDenied: "the AWS key isn't allowed to write to the bucket",
      InvalidAccessKeyId: "AWS_ACCESS_KEY_ID is not valid",
      SignatureDoesNotMatch: "AWS_SECRET_ACCESS_KEY is not valid",
      PermanentRedirect: "AWS_REGION doesn't match the bucket's region",
      AuthorizationHeaderMalformed: "AWS_REGION doesn't match the bucket's region",
    }[code] ?? code;
  return new ApiError(502, "STORAGE_ERROR", `Image storage rejected the ${action}: ${hint}.`, { cause: e });
};

const extFor = (mime) => ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" })[mime] ?? "bin";

/**
 * Stores image bytes on the public image storage and returns where they are.
 * Shared by the upload endpoint and the product CSV import (images downloaded
 * from links). Throws the same readable 503/502 errors as uploads.
 */
export const storeImageBuffer = async ({ buffer, mime, purpose = "product-image" }) => {
  assertStorageReady();
  const publicId = crypto.randomBytes(16).toString("hex");
  const key = `${purpose}/${publicId}.${extFor(mime)}`;
  try {
    const result = await uploadBuffer({ key, body: buffer, contentType: mime });
    return { url: result.url, key, publicId };
  } catch (e) {
    throw storageError(e, "upload");
  }
};

export const upload = async ({ file, purpose: rawPurpose }, req) => {
  if (!file?.buffer) throw ApiError.badRequest("VALIDATION_ERROR", "Choose an image file to upload", { field: "file" });
  const purpose = normalizePurpose(rawPurpose);
  if (!VALID_PURPOSES.has(purpose)) {
    throw ApiError.badRequest("VALIDATION_ERROR", `purpose must be one of ${[...VALID_PURPOSES].join(", ")}`, {
      field: "purpose",
    });
  }
  assertStorageReady();
  const publicId = crypto.randomBytes(16).toString("hex");
  const key = `${purpose}/${publicId}.${extFor(file.mimetype)}`;
  let result;
  try {
    result = await uploadBuffer({ key, body: file.buffer, contentType: file.mimetype });
  } catch (e) {
    throw storageError(e, "upload");
  }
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
  assertStorageReady();
  const key = `products/${productId}/${Date.now()}-${sanitizeName(fileName)}`;
  let result;
  try {
    result = await presignPut({ key, contentType: fileType, expiresIn: 300 });
  } catch (e) {
    throw storageError(e, "upload");
  }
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
  try {
    await deleteObject(key);
  } catch (e) {
    throw storageError(e, "delete");
  }
  await writeAudit({ req, action: "upload.delete", resource: "upload", resourceId: key });
  return { deleted: true, key };
};
