import { z } from "zod";

/**
 * Case-insensitive enum: "upi", "UPI" and "Upi" all mean UPI. The admin used
 * to Title-case every filter value, which turned "UPI" into "Upi" and "COD"
 * into "Cod", and the strict enum answered 400 — an empty Payments table.
 */
const looseEnum = (values) =>
  z.preprocess((v) => {
    if (typeof v !== "string") return v;
    const key = v.trim().toLowerCase().replace(/[\s_-]+/g, "");
    if (!key) return undefined;
    return values.find((x) => x.toLowerCase().replace(/[\s_-]+/g, "") === key) ?? v;
  }, z.enum(values).optional());

export const PAYMENT_METHOD_FILTERS = [
  "All",
  "UPI",
  "Card",
  "Netbanking",
  "Wallet",
  "EMI",
  "Pay Later",
  "Online",
  "COD",
];
export const PAYMENT_STATUS_FILTERS = ["All", "Captured", "Pending", "Failed", "Refunded"];

export const listSchema = z
  .object({
    method: looseEnum(PAYMENT_METHOD_FILTERS),
    status: looseEnum(PAYMENT_STATUS_FILTERS),
    dateFrom: z.string().optional(),
    dateTo: z.string().optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    sort: z.string().optional(),
  })
  .passthrough();

export const refundSchema = z.object({
  amount: z.number().positive(),
  reason: z.string().trim().min(1),
  idempotencyKey: z.string().optional(),
});
