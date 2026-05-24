import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created } from "../admin.response.js";
import * as svc from "./categories.service.js";

export const list = asyncHandler(async (_req, res) => ok(res, await svc.list()));
export const create = asyncHandler(async (req, res) => created(res, await svc.create(req.body, req)));
export const update = asyncHandler(async (req, res) => ok(res, await svc.update(req.params.id, req.body, req)));
export const remove = asyncHandler(async (req, res) => ok(res, await svc.remove(req.params.id, req)));
export const toggle = asyncHandler(async (req, res) => ok(res, await svc.toggle(req.params.id, req.body, req)));
export const reorder = asyncHandler(async (req, res) => ok(res, await svc.reorder(req.body, req)));

export const addSubcategory = asyncHandler(async (req, res) =>
  created(res, await svc.addSubcategory(req.params.categoryId, req.body, req)),
);
export const updateSubcategory = asyncHandler(async (req, res) =>
  ok(res, await svc.updateSubcategory(req.params.categoryId, req.params.id, req.body, req)),
);
export const removeSubcategory = asyncHandler(async (req, res) =>
  ok(res, await svc.removeSubcategory(req.params.categoryId, req.params.id, req)),
);
export const toggleSubcategory = asyncHandler(async (req, res) =>
  ok(res, await svc.toggleSubcategory(req.params.categoryId, req.params.id, req.body, req)),
);

export const importCsv = asyncHandler(async (req, res) => {
  const text = req.file?.buffer?.toString("utf8") ?? "";
  return ok(res, await svc.importCsv(text, req));
});
