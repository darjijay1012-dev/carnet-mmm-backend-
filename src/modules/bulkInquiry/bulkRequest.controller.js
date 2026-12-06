import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created } from "../../utils/ApiResponse.js";
import * as svc from "./bulkRequest.service.js";

export const create = asyncHandler(async (req, res) => created(res, await svc.createForCustomer(req.user, req.body)));
export const list = asyncHandler(async (req, res) => ok(res, await svc.listMine(req.user.id)));
export const getOne = asyncHandler(async (req, res) => ok(res, await svc.getMine(req.user.id, req.params.id)));
export const invoice = asyncHandler(async (req, res) => ok(res, await svc.myInvoiceUrl(req.user.id, req.params.id)));

/** Public signed link from the invoice email / WhatsApp message. */
export const invoiceLink = asyncHandler(async (req, res) => {
  const out = await svc.publicInvoice(req.params.token);
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Referrer-Policy", "no-referrer");
  if (out.redirect) return res.redirect(302, out.redirect);
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", `inline; filename="${out.filename}"`);
  res.setHeader("Content-Length", out.bytes.length);
  return res.status(200).end(out.bytes);
});
