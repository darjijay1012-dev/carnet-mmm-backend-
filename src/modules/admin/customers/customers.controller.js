import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, paginated } from "../admin.response.js";
import * as svc from "./customers.service.js";
import { listSchema } from "./customers.validation.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const summary = asyncHandler(async (_req, res) => ok(res, await svc.summary()));
export const detail = asyncHandler(async (req, res) => ok(res, await svc.getById(req.params.id)));
export const updateStatus = asyncHandler(async (req, res) =>
  ok(res, await svc.updateStatus(req.params.id, req.body, req)),
);

export const exportCsv = asyncHandler(async (req, res) => {
  // Same filters as the list (search / city / status), from the POST body.
  const parsed = listSchema.safeParse(req.body ?? {});
  const { content, filename } = await svc.exportCsv(parsed.success ? parsed.data : {});
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.status(200).send(content);
});
