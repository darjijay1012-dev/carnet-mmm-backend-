/**
 * Translation tables between internal enum values (snake_case, lowercase) and
 * the display values the admin frontend ships in API_SPEC.md.
 */

export const ORDER_STATUS_FROM_DB = {
  placed: "Placed",
  pending_payment: "Placed",
  confirmed: "Confirmed",
  packed: "Packed",
  dispatched: "Dispatched",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Return Requested",
};

export const ORDER_STATUS_TO_DB = {
  Placed: "placed",
  Confirmed: "confirmed",
  Packed: "packed",
  Dispatched: "dispatched",
  "Out for Delivery": "out_for_delivery",
  Delivered: "delivered",
  Cancelled: "cancelled",
  "Return Requested": "returned",
};

export const ADMIN_ORDER_STATUSES = Object.keys(ORDER_STATUS_TO_DB);

export const PAYMENT_METHOD_FROM_DB = (method) =>
  method === "cod" ? "COD" : "UPI"; // online → UPI by default; refined per-record when gateway data present

export const PAYMENT_METHOD_TO_DB = (method) => (method === "COD" ? "cod" : "online");

export const PAYMENT_STATUS_FROM_DB = {
  paid: "Captured",
  authorized: "Captured",
  pending: "Pending",
  failed: "Failed",
  refunded: "Refunded",
  cancelled: "Failed",
};

export const PRODUCT_STATUS = {
  toDisplay: (p) => {
    if (!p.isActive) return "Draft";
    if ((p.stock ?? 0) <= 0) return "Out of Stock";
    return "Active";
  },
};

export const REVIEW_STATUS_FROM_DB = {
  pending: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  flagged: "Flagged",
};

export const REVIEW_STATUS_TO_DB = {
  Pending: "pending",
  Approved: "approved",
  Rejected: "rejected",
  Flagged: "flagged",
};

export const RETURN_STATUS_FROM_DB = {
  requested: "Pending",
  approved: "Approved",
  rejected: "Rejected",
  picked: "Approved",
  received: "Refund Initiated",
  refunded: "Completed",
};

export const initials = (name) =>
  // `name` is nullable for phone-only signups; default param doesn't catch null.
  String(name ?? "")
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("") || "?";

export const formatRupees = (n) => Number(n ?? 0);
