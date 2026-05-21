import { ulid } from "ulid";
import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import { presignPut, uploadBuffer } from "../../services/s3.service.js";

const extOf = (mime) => (mime === "image/png" ? "png" : mime === "image/webp" ? "webp" : "jpg");

const buildKey = (userId, purpose, mime) => {
  const now = new Date();
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, "0");
  return `uploads/${userId}/${purpose}/${y}/${m}/${ulid()}.${extOf(mime)}`;
};

export const presign = asyncHandler(async (req, res) => {
  const { purpose, contentType } = req.body;
  const key = buildKey(req.user.id, purpose, contentType);
  const data = await presignPut({ key, contentType });
  return ok(res, data);
});

export const direct = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest("FILE_REQUIRED", "File is required", { field: "file" });
  const purpose = req.body.purpose ?? "ticket";
  const key = buildKey(req.user.id, purpose, req.file.mimetype);
  const { url } = await uploadBuffer({
    key,
    body: req.file.buffer,
    contentType: req.file.mimetype,
  });
  return created(res, { fileKey: key, publicUrl: url });
});
