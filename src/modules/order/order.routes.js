import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import { requireCustomerOrAdmin } from "../../middlewares/customerOrAdmin.middleware.js";
import { invoiceLimiter } from "../../middlewares/rateLimit.middleware.js";
import validate from "../../middlewares/validate.middleware.js";
import * as ctl from "./order.controller.js";
import * as invoiceCtl from "./invoice.controller.js";
import * as tracking from "./tracking.controller.js";
import * as returnsCtl from "./returns.controller.js";
import {
  cancelOrderSchema,
  listOrdersSchema,
  placeOrderSchema,
  requestReturnSchema,
} from "./order.validation.js";

const router = Router();

// Mounted ahead of the router-wide customer guard below: an invoice is fetched
// by the customer who owns the order OR by an admin, so it uses the
// customer-or-admin bridge instead. The limiter sits after the guard so it can
// key on the authenticated identity rather than the IP.
router.get("/:id/invoice", requireCustomerOrAdmin, invoiceLimiter, invoiceCtl.getInvoice);

router.use(requireAuth);

router.get("/", validate({ query: listOrdersSchema }), ctl.list);
router.post("/", validate({ body: placeOrderSchema }), ctl.placeOrder);

router.get("/:id", ctl.detail);
router.post("/:id/cancel", validate({ body: cancelOrderSchema }), ctl.cancel);
router.post("/:id/reorder", ctl.reorder);
router.get("/:id/invoice.pdf", invoiceLimiter, invoiceCtl.getInvoice);

// tracking
router.get("/:id/tracking", tracking.getTracking);

// returns
router.post("/:id/returns", validate({ body: requestReturnSchema }), returnsCtl.requestReturn);
router.get("/:id/returns/:returnId", returnsCtl.getReturn);

export default router;
