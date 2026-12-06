/**
 * How a refund is described to the customer — the app (order detail/list),
 * push notifications and emails all read from here so they can never disagree.
 *
 * Razorpay's "processed" means Razorpay has sent the money to the customer's
 * bank; the bank still takes 5–7 working days to show it. So nothing here ever
 * says the money was received or credited.
 */

export const REFUND_LABELS = {
  initiated: "Refund initiated",
  processed: "Refund processed by Razorpay — reaches your bank in 5–7 working days",
  failed: "Refund delayed — our team is on it",
};

// A manual refund (COD orders) is recorded by the admin after sending the money
// by UPI / bank transfer — Razorpay is not involved.
export const MANUAL_PROCESSED_LABEL = "Refund sent to your bank account — may take up to 3 working days to reflect";

/** Internal refund status (pending | processed | failed) → customer status. */
export const customerRefundStatus = (status) =>
  status === "processed" ? "processed" : status === "failed" ? "failed" : "initiated";

export const refundLabel = (refund) => {
  const status = customerRefundStatus(refund?.status);
  if (status === "processed" && refund?.method === "manual") return MANUAL_PROCESSED_LABEL;
  return REFUND_LABELS[status];
};

/** Bank reference the customer can quote to their bank (RRN/ARN, or the manual UTR). */
export const refundBankReference = (refund) =>
  refund?.bankReference ?? (refund?.method === "manual" ? (refund?.reference ?? null) : null);

/** Contract C: `refund` on the customer order detail / list. Null when none. */
export const customerRefundView = (refund) =>
  refund
    ? {
        status: customerRefundStatus(refund.status),
        label: refundLabel(refund),
        amount: refund.amount,
        method: refund.method ?? null,
        initiatedAt: refund.createdAt ?? null,
        processedAt: refund.processedAt ?? null,
        expectedBy: refund.expectedBy ?? null,
        bankReference: refundBankReference(refund),
      }
    : null;

/** `days` working days (Mon–Fri) after `from`. */
export const addWorkingDays = (from, days) => {
  const d = new Date(from);
  let left = days;
  while (left > 0) {
    d.setDate(d.getDate() + 1);
    const wd = d.getDay();
    if (wd !== 0 && wd !== 6) left -= 1;
  }
  return d;
};

/** Razorpay puts the bank's reference for a refund in acquirer_data (rrn for UPI, arn for cards). */
export const bankReferenceFromRazorpay = (entity) => {
  const a = entity?.acquirer_data ?? {};
  return a.rrn || a.arn || a.utr || null;
};

/** "₹1,234.5" → "₹1,234.50"-style amount for customer copy. */
export const inr = (n) => {
  const v = Number(n ?? 0);
  return `₹${v.toLocaleString("en-IN", { minimumFractionDigits: Number.isInteger(v) ? 0 : 2, maximumFractionDigits: 2 })}`;
};
