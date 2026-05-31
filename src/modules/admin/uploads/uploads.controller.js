import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created } from "../admin.response.js";
import * as svc from "./uploads.service.js";

export const upload = asyncHandler(async (req, res) =>
  created(res, await svc.upload({ file: req.file, purpose: req.body.purpose }, req)),
);

export const presign = asyncHandler(async (req, res) => ok(res, await svc.presign(req.body, req)));

export const removeByUrl = asyncHandler(async (req, res) => ok(res, await svc.removeByUrl(req.body.imageUrl, req)));

export const remove = asyncHandler(async (req, res) => ok(res, await svc.remove(req.params.publicId, req)));
