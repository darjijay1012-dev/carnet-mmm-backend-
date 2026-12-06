import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import * as ctl from "./bulkRequest.controller.js";
import { createRequestSchema } from "./bulkRequest.validation.js";

/**
 * /v1/bulk-requests — the customer's bulk requests (Profile → Bulk Orders).
 * The store prices, invoices and manages them by hand from the admin panel.
 */
const router = Router();

// Public: the signed link sent by email / WhatsApp. Must stay above requireAuth.
router.get("/invoice-link/:token", ctl.invoiceLink);

router.use(requireAuth);
router.post("/", validate({ body: createRequestSchema }), ctl.create);
router.get("/", ctl.list);
router.get("/:id", ctl.getOne);
router.get("/:id/invoice", ctl.invoice);

export default router;
