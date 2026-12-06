import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created } from "../../utils/ApiResponse.js";
import { createFromLegacyInquiry, legacyMine } from "./bulkRequest.service.js";

/**
 * LEGACY — POST /v1/bulk-inquiries, used by app builds from before bulk
 * requests (still on the Play Store). Each inquiry becomes a bulk request:
 * businessName = institution || name, one custom line from productsNeeded.
 */
export const submit = asyncHandler(async (req, res) => {
  const doc = await createFromLegacyInquiry(req.body, req.user ?? null);
  return created(res, { id: doc._id, status: doc.status, requestNumber: doc.requestNumber });
});

export const myInquiries = asyncHandler(async (req, res) => ok(res, await legacyMine(req.user.id)));
