import asyncHandler from "../../../utils/asyncHandler.js";
import { ok, paginated } from "../admin.response.js";
import * as svc from "./orders.service.js";
import { sendPdf } from "../../order/invoice.controller.js";

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(req.validatedQuery ?? req.query);
  return paginated(res, data, meta);
});

export const counts = asyncHandler(async (_req, res) => ok(res, await svc.counts()));

export const detail = asyncHandler(async (req, res) => ok(res, await svc.getById(req.params.id)));

export const updateStatus = asyncHandler(async (req, res) =>
  ok(res, await svc.updateStatus(req.params.id, req.body, req)),
);

export const updateInternalNote = asyncHandler(async (req, res) =>
  ok(res, await svc.updateInternalNote(req.params.id, req.body, req)),
);

export const cancel = asyncHandler(async (req, res) =>
  ok(res, await svc.cancel(req.params.id, req.body, req)),
);

export const retryRefund = asyncHandler(async (req, res) =>
  ok(res, await svc.retryRefund(req.params.id, req)),
);

export const bulkStatus = asyncHandler(async (req, res) =>
  ok(res, await svc.bulkStatus(req.body, req)),
);

export const exportCsv = asyncHandler(async (req, res) => {
  const { content, filename } = await svc.exportCsv(req.body ?? {});
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
  res.status(200).send(content);
});

export const invoicePdf = asyncHandler(async (req, res) => {
  const { bytes, filename } = await svc.invoicePdf(req.params.id);
  return sendPdf(res, bytes, filename, { inline: req.query.inline === "1" });
});

export const invoiceHtml = asyncHandler(async (req, res) => {
  const html = await svc.invoiceHtml(req.params.id);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "private, no-store");
  res.status(200).send(html);
});

export const invoiceEmail = asyncHandler(async (req, res) =>
  ok(res, await svc.invoiceEmail(req.params.id, req.body ?? {}, req)),
);

export const shipmentAction = asyncHandler(async (req, res) =>
  ok(res, await svc.shipmentAction(req.params.id, req.body, req)),
);
