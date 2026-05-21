import asyncHandler from "../../utils/asyncHandler.js";
import { ok } from "../../utils/ApiResponse.js";
import * as svc from "./payment.service.js";

export const verify = asyncHandler(async (req, res) => ok(res, await svc.verifyPayment(req.user.id, req.body)));
export const codConfirm = asyncHandler(async (req, res) =>
  ok(res, await svc.confirmCod(req.user.id, req.body)),
);
export const cancel = asyncHandler(async (req, res) =>
  ok(res, await svc.cancelPayment(req.user.id, req.body)),
);
export const refundStatus = asyncHandler(async (req, res) =>
  ok(res, await svc.getRefundStatus(req.user.id, req.params.paymentId)),
);
