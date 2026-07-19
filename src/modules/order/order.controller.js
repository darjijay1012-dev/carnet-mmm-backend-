import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created } from "../../utils/ApiResponse.js";
import * as svc from "./order.service.js";

export const quote = asyncHandler(async (req, res) => ok(res, await svc.quote(req.user.id, req.body)));

export const placeOrder = asyncHandler(async (req, res) => {
  const data = await svc.placeOrder(req.user.id, req.body, {
    ip: req.ip,
    userAgent: req.get("user-agent"),
  });
  return created(res, data);
});

export const list = asyncHandler(async (req, res) =>
  ok(res, await svc.listOrders(req.user.id, req.validatedQuery)),
);

export const detail = asyncHandler(async (req, res) =>
  ok(res, await svc.getOrder(req.user.id, req.params.id)),
);

export const cancel = asyncHandler(async (req, res) =>
  ok(res, await svc.cancelOrder(req.user.id, req.params.id, req.body)),
);

export const reorder = asyncHandler(async (req, res) =>
  ok(res, await svc.reorder(req.user.id, req.params.id)),
);

// SUPERSEDED by invoice.controller.js — no route points here. Do not wire it back
// up; it redirects to the unused `invoiceUrl` field. Retained pending cleanup.
export const invoice = asyncHandler(async (req, res) => {
  const order = await svc.getOrder(req.user.id, req.params.id);
  // Real impl: stream a PDF from S3. Stub returns JSON link so the route is wired.
  if (order.invoiceUrl) return res.redirect(order.invoiceUrl);
  return ok(res, { message: "Invoice not yet generated", orderId: order.id }, 202);
});
