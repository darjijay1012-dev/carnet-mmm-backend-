import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, created, paginated } from "../admin.response.js";
import * as svc from "./products.service.js";
import * as importSvc from "./products.import.js";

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
export const backdrops = asyncHandler(async (req, res) => ok(res, await svc.setBackdrops(req.body, req)));
export const photo = asyncHandler(async (req, res) => {
  const { buffer, mime } = await svc.photoOf(req.params.id);
  res.setHeader("Content-Type", mime);
  res.setHeader("Cache-Control", "private, max-age=300");
  res.status(200).send(buffer);
});
export const duplicate = asyncHandler(async (req, res) => created(res, await svc.duplicate(req.params.id, req)));

const runImport = (dryRun) =>
  asyncHandler(async (req, res) => {
    const result = await importSvc.importProducts(
      {
        file: req.file,
        dryRun: dryRun || req.body?.dryRun,
        imageMap: req.body?.imageMap,
        imageFiles: req.body?.imageFiles,
      },
      req,
    );
    return ok(res, result);
  });

export const importCsv = runImport(false);
export const checkCsv = runImport(true);

export const exportCsv = asyncHandler(async (req, res) => {
  const { content, filename } = await importSvc.exportProducts(req.body ?? {});
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.status(200).send(content);
});
