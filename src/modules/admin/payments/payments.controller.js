import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, paginated } from "../admin.response.js";
import * as svc from "./payments.service.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const summary = asyncHandler(async (req, res) => ok(res, await svc.summary(req.query)));
export const methodBreakdown = asyncHandler(async (req, res) => ok(res, await svc.methodBreakdown(req.query)));
export const refund = asyncHandler(async (req, res) => ok(res, await svc.refund(req.params.id, req.body, req)));

export const exportCsv = asyncHandler(async (req, res) => {
  const { content, filename } = await svc.exportCsv(req.body ?? {});
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.status(200).send(content);
});
