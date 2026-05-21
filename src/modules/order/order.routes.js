import { Router } from "express";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import validate from "../../middlewares/validate.middleware.js";
import * as ctl from "./order.controller.js";
import * as tracking from "./tracking.controller.js";
import * as returnsCtl from "./returns.controller.js";
import {
  cancelOrderSchema,
  listOrdersSchema,
  placeOrderSchema,
  requestReturnSchema,
} from "./order.validation.js";

const router = Router();
router.use(requireAuth);

router.get("/", validate({ query: listOrdersSchema }), ctl.list);
router.post("/", validate({ body: placeOrderSchema }), ctl.placeOrder);

router.get("/:id", ctl.detail);
router.post("/:id/cancel", validate({ body: cancelOrderSchema }), ctl.cancel);
router.post("/:id/reorder", ctl.reorder);
router.get("/:id/invoice.pdf", ctl.invoice);

// tracking
router.get("/:id/tracking", tracking.getTracking);

// returns
router.post("/:id/returns", validate({ body: requestReturnSchema }), returnsCtl.requestReturn);
router.get("/:id/returns/:returnId", returnsCtl.getReturn);

export default router;
