import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, paginated } from "../admin.response.js";
import * as svc from "./automation.service.js";

export const listJobs = asyncHandler(async (_req, res) => {
  const { data, meta } = await svc.listJobs();
  return paginated(res, data, meta);
});

export const updateJob = asyncHandler(async (req, res) =>
  ok(res, await svc.updateJob(req.params.key, req.body, req)),
);

export const runJob = asyncHandler(async (req, res) =>
  ok(res, await svc.runJob(req.params.key, req)),
);

export const listRuns = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.listRuns(req.query);
  return paginated(res, data, meta);
});
