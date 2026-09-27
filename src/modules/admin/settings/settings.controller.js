import asyncHandler from "../../../utils/asyncHandler.js";
import { ok } from "../admin.response.js";
import * as svc from "./settings.service.js";

export const get = asyncHandler(async (_req, res) => ok(res, await svc.get()));
export const update = asyncHandler(async (req, res) => ok(res, await svc.update(req.body, req)));
export const testRazorpay = asyncHandler(async (_req, res) => ok(res, await svc.testRazorpay()));
export const testShiprocket = asyncHandler(async (req, res) => ok(res, await svc.testShiprocket(req.body)));
export const shiprocketPickupLocations = asyncHandler(async (_req, res) => ok(res, await svc.shiprocketPickupLocations()));
export const testSmtp = asyncHandler(async (_req, res) => ok(res, await svc.testSmtp()));
export const pincodeCheck = asyncHandler(async (req, res) => ok(res, await svc.pincodeCheck(req.body)));
