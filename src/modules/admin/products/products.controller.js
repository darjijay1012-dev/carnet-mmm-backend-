import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created, paginated } from "../admin.response.js";
import * as svc from "./products.service.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const lowStock = asyncHandler(async (_req, res) => ok(res, await svc.lowStock()));
export const ownChoices = asyncHandler(async (_req, res) => ok(res, await svc.ownChoices()));
export const detail = asyncHandler(async (req, res) => ok(res, await svc.getById(req.params.id)));
export const create = asyncHandler(async (req, res) => created(res, await svc.create(req.body, req)));
export const update = asyncHandler(async (req, res) => ok(res, await svc.update(req.params.id, req.body, req)));
export const remove = asyncHandler(async (req, res) => ok(res, await svc.remove(req.params.id, req)));
export const bulk = asyncHandler(async (req, res) => ok(res, await svc.bulkPatch(req.body, req)));
export const duplicate = asyncHandler(async (req, res) => created(res, await svc.duplicate(req.params.id, req)));

export const importCsv = asyncHandler(async (req, res) => {
  if (!req.file?.buffer) return res.status(400).json({ success: false, error: { code: "VALIDATION_ERROR", message: "file required" } });
  const text = req.file.buffer.toString("utf8");
  return ok(res, await svc.importProducts(text, req));
});
