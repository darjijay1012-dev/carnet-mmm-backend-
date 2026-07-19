import asyncHandler from "../../utils/asyncHandler.js";
import ApiError from "../../utils/ApiError.js";
import { ok } from "../../utils/ApiResponse.js";
import { getPrivateObjectBuffer } from "../../services/s3.service.js";
import Order from "./order.model.js";
import {
  ensureInvoice,
  signedInvoiceUrl,
  invoiceFilename,
  NO_INVOICE_STATUSES,
} from "./invoice.service.js";

/**
 * GET /orders/:id/invoice
 *
 * Auth is handled by `requireCustomerOrAdmin`, which populates `req.admin` for
 * admin sessions and `req.user` for customers.
 */
export const getInvoice = asyncHandler(async (req, res) => {
  const isAdmin = Boolean(req.admin);
  const order = await Order.findById(req.params.id);

  // A customer asking for someone else's order gets the same 404 as a customer
  // asking for one that does not exist. Matches order.service.getOrder, which
  // filters by userId, and avoids confirming that an order ID is real.
  if (!order || (!isAdmin && order.userId !== req.user.id)) {
    throw ApiError.notFound("ORDER_NOT_FOUND", "Order not found");
  }

  // No invoice exists before the order is confirmed. `returned` is deliberately
  // absent from this list — a returned order was invoiced and keeps that
  // invoice; reversing it is a credit note, not a deletion.
  if (NO_INVOICE_STATUSES.includes(order.status)) {
    throw ApiError.conflict(
      "INVOICE_NOT_AVAILABLE",
      "Invoice is issued once the order is confirmed",
    );
  }

  const { number, key, warnings, buffer } = await ensureInvoice(order);
  const wantsDownload = req.query.download === "1";

  if (wantsDownload) {
    // Reuse the buffer when this request generated it; otherwise fetch it back.
    const bytes = buffer ?? (await getPrivateObjectBuffer(key));
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="${invoiceFilename(number)}"`);
    res.setHeader("Content-Length", bytes.length);
    res.setHeader("Cache-Control", "private, no-store");
    return res.status(200).end(bytes);
  }

  // Signed fresh on every request — stored URLs expire, which is why the schema
  // persists the object key instead.
  const url = await signedInvoiceUrl(key, { number });
  return ok(res, { number, url, warnings });
});

export default { getInvoice };
