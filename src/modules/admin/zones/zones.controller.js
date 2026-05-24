import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created } from "../admin.response.js";
import * as svc from "./zones.service.js";

export const list = asyncHandler(async (_req, res) => ok(res, await svc.list()));
export const create = asyncHandler(async (req, res) => created(res, await svc.create(req.body, req)));
export const update = asyncHandler(async (req, res) => ok(res, await svc.update(req.params.id, req.body, req)));
export const remove = asyncHandler(async (req, res) => ok(res, await svc.remove(req.params.id, req)));
export const lookup = asyncHandler(async (req, res) => ok(res, await svc.lookup(req.query)));
export const importPincodes = asyncHandler(async (req, res) =>
  ok(res, await svc.importPincodes(req.file?.buffer?.toString("utf8") ?? "", req)),
);
