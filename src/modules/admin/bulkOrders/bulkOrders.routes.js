import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./bulkOrders.controller.js";
import {
  countsSchema,
  createSchema,
  customersSchema,
  listSchema,
  paymentSchema,
  quoteSchema,
  sendSchema,
  updateSchema,
} from "./bulkOrders.validation.js";

/**
 * Bulk orders = bulk REQUESTS: sent by customers from the app (or the legacy
 * bulk-inquiry endpoint) or created by an admin ("Generate new bill"), then
 * priced, invoiced, sent and marked paid by hand. Gated on the orders
 * permissions so everyone who handles orders sees them.
 */
const router = Router();
router.use(requireAdmin);

const read = requirePerms("orders:read");
const write = requirePerms("orders:write");

router.get("/", read, validate({ query: listSchema }), ctl.list);
router.get("/counts", read, validate({ query: countsSchema }), ctl.counts);
router.get("/new-count", read, ctl.newCount);
router.get("/customers", read, validate({ query: customersSchema }), ctl.customers);
router.post("/", write, validate({ body: createSchema }), ctl.create);
router.get("/:id", read, ctl.getOne);
router.patch("/:id", write, validate({ body: updateSchema }), ctl.update);
router.put("/:id/quote", write, validate({ body: quoteSchema }), ctl.putQuote);
router.post("/:id/invoice", write, ctl.generateInvoice);
router.get("/:id/invoice/preview", read, ctl.invoicePreview);
router.get("/:id/invoice/pdf", read, ctl.invoicePdf);
router.post("/:id/send", write, validate({ body: sendSchema }), ctl.send);
router.post("/:id/payment", write, validate({ body: paymentSchema }), ctl.payment);

export default router;
