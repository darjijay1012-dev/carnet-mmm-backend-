import asyncHandler from "../../../utils/asyncHandler.js";
import { ok } from "../admin.response.js";
import * as svc from "./analytics.service.js";

export const kpis = asyncHandler(async (req, res) => ok(res, await svc.kpis(req.query)));
export const dailyRevenue = asyncHandler(async (req, res) => ok(res, await svc.dailyRevenue(req.query)));
export const categoryRevenue = asyncHandler(async (req, res) => ok(res, await svc.categoryRevenue(req.query)));
export const topProducts = asyncHandler(async (req, res) => ok(res, await svc.topProducts(req.query)));
export const prepaidVsCod = asyncHandler(async (req, res) => ok(res, await svc.prepaidVsCod(req.query)));
export const customerAcquisition = asyncHandler(async (req, res) => ok(res, await svc.customerAcquisition(req.query)));
export const newVsReturning = asyncHandler(async (req, res) => ok(res, await svc.newVsReturning(req.query)));

export const exportCsv = asyncHandler(async (req, res) => {
  const { content, filename } = await svc.exportCsv(req.body ?? {});
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.status(200).send(content);
});

export const exportPdf = asyncHandler(async (req, res) => {
  const { content, filename, mime } = await svc.exportPdf(req.body ?? {});
  res.setHeader("Content-Type", mime ?? "application/pdf");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.status(200).send(content);
});
