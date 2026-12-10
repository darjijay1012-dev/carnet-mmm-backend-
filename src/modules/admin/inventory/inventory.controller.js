import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, paginated } from "../admin.response.js";
import * as svc from "./inventory.service.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const summary = asyncHandler(async (_req, res) => ok(res, await svc.summary()));

export const setStock = asyncHandler(async (req, res) =>
  ok(res, await svc.setStock(req.params.productId, req.body, req)),
);

export const adjust = asyncHandler(async (req, res) =>
  ok(res, await svc.adjustStock(req.params.productId, req.body, req)),
);

export const restockRequest = asyncHandler(async (req, res) =>
  ok(res, await svc.restockRequest(req.params.productId, req.body, req)),
);

export const importCsv = asyncHandler(async (req, res) =>
  ok(res, await svc.importCsv(req.file?.buffer?.toString("utf8") ?? "")),
);

export const exportCsv = asyncHandler(async (req, res) => {
  const { content, filename } = await svc.exportCsv(req.body ?? {});
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.status(200).send(content);
});
