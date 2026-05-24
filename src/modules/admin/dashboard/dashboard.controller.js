import asyncHandler from "../../../utils/asyncHandler.js";
import { ok } from "../admin.response.js";
import * as svc from "./dashboard.service.js";

export const stats = asyncHandler(async (_req, res) => ok(res, await svc.stats()));

export const revenueChart = asyncHandler(async (req, res) =>
  ok(res, await svc.revenueChart(req.query.period)),
);

export const categoryOrders = asyncHandler(async (_req, res) => {
  const { data, totalOrders } = await svc.categoryOrders();
  return res.status(200).json({ success: true, data, totalOrders });
});

export const recentOrders = asyncHandler(async (req, res) =>
  ok(res, await svc.recentOrders(Number.parseInt(req.query.limit, 10) || 8)),
);

export const topProducts = asyncHandler(async (req, res) =>
  ok(res, await svc.topProducts(Number.parseInt(req.query.limit, 10) || 6)),
);
