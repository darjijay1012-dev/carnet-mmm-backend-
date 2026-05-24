import crypto from "node:crypto";
import path from "node:path";
import ApiError from "../../../utils/ApiError.js";
import { deleteObject, uploadBuffer } from "../../../services/s3.service.js";
import { writeAudit } from "../models/auditLog.model.js";

const VALID_PURPOSES = new Set([
  "product-image",
  "banner",
  "notification-image",
  "category-icon",
  "review-attachment",
  "return-proof",
  "avatar",
]);

const extFor = (mime) => ({ "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" })[mime] ?? "bin";

export const upload = async ({ file, purpose }, req) => {
  if (!file?.buffer) throw ApiError.badRequest("VALIDATION_ERROR", "file is required", { field: "file" });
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
