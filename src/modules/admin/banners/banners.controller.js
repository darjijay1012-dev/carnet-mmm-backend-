import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created } from "../admin.response.js";
import * as svc from "./banners.service.js";

export const list = asyncHandler(async (req, res) => ok(res, await svc.list(req.validatedQuery ?? req.query)));
export const create = asyncHandler(async (req, res) => created(res, await svc.create(req.body, req)));
export const update = asyncHandler(async (req, res) => ok(res, await svc.update(req.params.id, req.body, req)));
export const remove = asyncHandler(async (req, res) => ok(res, await svc.remove(req.params.id, req)));
export const toggle = asyncHandler(async (req, res) => ok(res, await svc.toggle(req.params.id, req.body, req)));
export const use = asyncHandler(async (req, res) => ok(res, await svc.use(req.body, req)));
export const reorder = asyncHandler(async (req, res) => ok(res, await svc.reorder(req.body, req)));
