/** Bulk request statuses, labels and the legacy-status mapping. */

export const BULK_STATUSES = ["received", "in_review", "quoted", "invoiced", "paid", "completed", "cancelled"];

export const BULK_STATUS_LABELS = {
  received: "New request",
  in_review: "In review",
  quoted: "Quoted",
  invoiced: "Invoiced",
  paid: "Paid",
  completed: "Completed",
  cancelled: "Cancelled",
};

/** Values written by the old bulk-inquiry flow, and what they now mean. */
export const LEGACY_STATUS_MAP = { contacted: "in_review", closed: "completed" };

/** Stored status → current status (legacy values folded in). */
export const normalizeStatus = (s) => LEGACY_STATUS_MAP[s] ?? (BULK_STATUSES.includes(s) ? s : "received");

/** Mongo filter value for a (current) status, matching its legacy alias too. */
export const statusFilterValue = (status) => {
  const legacy = Object.entries(LEGACY_STATUS_MAP).filter(([, v]) => v === status).map(([k]) => k);
  return legacy.length ? { $in: [status, ...legacy] } : status;
};

/** Statuses at which the customer can see the quote. */
export const QUOTE_VISIBLE_STATUSES = ["quoted", "invoiced", "paid", "completed"];

/** Status changes the customer is told about (push). */
export const CUSTOMER_NOTIFY_STATUSES = ["quoted", "invoiced", "paid", "completed", "cancelled"];

export const PAYMENT_STATUSES = ["unpaid", "partial", "paid"];
export const PAYMENT_METHODS = ["upi", "bank", "cash", "cheque", "other"];

export const PAYMENT_STATUS_LABELS = { unpaid: "Unpaid", partial: "Partially paid", paid: "Paid" };
export const PAYMENT_METHOD_LABELS = {
  upi: "UPI",
  bank: "Bank transfer",
  cash: "Cash",
  cheque: "Cheque",
  other: "Other",
};

export const GSTIN_RE = /^[0-9]{2}[A-Z]{5}[0-9]{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/;
