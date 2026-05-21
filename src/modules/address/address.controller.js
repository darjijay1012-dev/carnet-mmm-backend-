import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created, noContent } from "../../utils/ApiResponse.js";
import * as svc from "./address.service.js";

export const list = asyncHandler(async (req, res) => {
  return ok(res, { data: await svc.listAddresses(req.user.id) });
});

export const create = asyncHandler(async (req, res) => {
  return created(res, await svc.createAddress(req.user.id, req.body));
});

export const update = asyncHandler(async (req, res) => {
  return ok(res, await svc.updateAddress(req.user.id, req.params.id, req.body));
});

export const remove = asyncHandler(async (req, res) => {
  await svc.deleteAddress(req.user.id, req.params.id);
  return noContent(res);
});

export const setDefault = asyncHandler(async (req, res) => {
  return ok(res, await svc.setDefault(req.user.id, req.params.id));
});

export const reverseGeocode = asyncHandler(async (req, res) => {
  return ok(res, await svc.reverseGeocode(req.validatedQuery));
});

export const serviceability = asyncHandler(async (req, res) => {
  return ok(res, await svc.checkServiceability(req.params.pincode));
});
