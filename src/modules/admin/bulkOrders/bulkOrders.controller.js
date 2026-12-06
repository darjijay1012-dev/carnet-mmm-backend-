import asyncHandler from "../../../utils/asyncHandler.js";
import { created, ok, paginated } from "../admin.response.js";
import { sendPdf } from "../../order/invoice.controller.js";
import * as svc from "./bulkOrders.service.js";

const q = (req) => req.validatedQuery ?? req.query;

export const list = asyncHandler(async (req, res) => {
  const { data, meta } = await svc.list(q(req));
  return paginated(res, data, meta);
});
export const counts = asyncHandler(async (req, res) => ok(res, await svc.counts(q(req))));
export const newCount = asyncHandler(async (_req, res) => ok(res, await svc.newCount()));
export const customers = asyncHandler(async (req, res) => ok(res, await svc.customers(q(req))));
export const getOne = asyncHandler(async (req, res) => ok(res, await svc.getById(req.params.id)));
export const update = asyncHandler(async (req, res) => ok(res, await svc.update(req.params.id, req.body, req)));
export const putQuote = asyncHandler(async (req, res) => ok(res, await svc.putQuote(req.params.id, req.body, req)));
export const generateInvoice = asyncHandler(async (req, res) => ok(res, await svc.generateInvoice(req.params.id, req)));
export const invoicePreview = asyncHandler(async (req, res) => {
  const html = await svc.invoicePreview(req.params.id);
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "private, no-store");
  return res.status(200).send(html);
});
export const invoicePdf = asyncHandler(async (req, res) => {
  const { bytes, filename } = await svc.invoicePdf(req.params.id);
  return sendPdf(res, bytes, filename);
});
export const send = asyncHandler(async (req, res) => ok(res, await svc.send(req.params.id, req.body, req)));
export const payment = asyncHandler(async (req, res) => ok(res, await svc.recordPayment(req.params.id, req.body, req)));
export const create = asyncHandler(async (req, res) => created(res, await svc.create(req.body, req)));
