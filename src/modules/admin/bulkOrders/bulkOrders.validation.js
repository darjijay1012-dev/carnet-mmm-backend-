import { z } from "zod";
import {
  BULK_STATUSES,
  GSTIN_RE,
  LEGACY_STATUS_MAP,
  PAYMENT_METHODS,
  PAYMENT_STATUSES,
} from "../../bulkInquiry/bulkRequest.constants.js";
import { emailSchema, optionalPhone, requestLinesSchema } from "../../bulkInquiry/bulkRequest.validation.js";

export { BULK_STATUSES };

const blankToNull = (v) => (typeof v === "string" && v.trim() === "" ? null : v);
const optText = (max) => z.preprocess(blankToNull, z.string().trim().max(max).nullable().optional());

/** Current statuses; legacy values from older panels are accepted and mapped. */
const statusInput = z
  .enum([...BULK_STATUSES, ...Object.keys(LEGACY_STATUS_MAP)])
  .transform((s) => LEGACY_STATUS_MAP[s] ?? s);

export const listSchema = z
  .object({
    status: z.enum(["all", ...BULK_STATUSES, ...Object.keys(LEGACY_STATUS_MAP)]).optional(),
    search: z.string().trim().max(120).optional(),
    customer: z.string().trim().max(160).optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

export const countsSchema = z.object({ search: z.string().trim().max(120).optional() }).passthrough();
export const customersSchema = z.object({ search: z.string().trim().max(120).optional() }).passthrough();

const gstin = z.preprocess(
  (v) => (typeof v === "string" ? (v.trim() === "" ? null : v.trim().toUpperCase()) : v),
  z.string().regex(GSTIN_RE, "Enter a valid 15-character GSTIN, e.g. 24ABCDE1234F1Z5").nullable().optional(),
);

const addressSchema = z
  .object({
    line1: optText(200),
    line2: optText(200),
    city: optText(80),
    state: optText(80),
    pincode: z.preprocess(blankToNull, z.string().trim().regex(/^\d{6}$/, "Pincode must be 6 digits").nullable().optional()),
  })
  .strict();

export const billingSchema = z
  .object({
    businessName: z.preprocess(blankToNull, z.string().trim().min(2).max(120).nullable().optional()),
    contactName: optText(120),
    email: z.preprocess(blankToNull, emailSchema.nullable().optional()),
    phone: optionalPhone,
    gstin,
    address: addressSchema.optional(),
  })
  .strict();

/** PATCH /:id — status, internal note, billing details. */
export const updateSchema = z
  .object({
    status: statusInput.optional(),
    adminNote: optText(2000),
    billing: billingSchema.optional(),
    // Legacy field written by older panels; kept so they keep working.
    quotedAmount: z.preprocess(blankToNull, z.coerce.number().nonnegative().max(100_000_000).nullable().optional()),
  })
  .refine((v) => Object.values(v).some((x) => x !== undefined), { message: "Nothing to update" });

const money = z.coerce.number().finite().nonnegative().max(100_000_000);

export const quoteLineSchema = z
  .object({
    productId: z.preprocess(blankToNull, z.string().trim().min(1).max(64).nullable().optional()),
    name: z.preprocess(blankToNull, z.string().trim().min(1).max(200).nullable().optional()),
    hsnCode: optText(20),
    gstRate: z.preprocess(blankToNull, z.coerce.number().min(0).max(28).nullable().optional()),
    qty: z.coerce.number().int("Quantity must be a whole number").min(1).max(1_000_000),
    unitPrice: money,
  })
  .refine((l) => l.productId || l.name, { message: "Enter a name for this line", path: ["name"] });

/** PUT /:id/quote — every total is recomputed server-side. */
export const quoteSchema = z.object({
  lines: z.array(quoteLineSchema).min(1, "Add at least one line").max(200, "At most 200 lines"),
  discount: money.optional(),
  delivery: money.optional(),
  notes: optText(2000),
  validUntil: z.preprocess(blankToNull, z.coerce.date().nullable().optional()),
});

/**
 * POST /:id/send. Strict on purpose: there is NO recipient field — the bill
 * goes only to the request's own billing email and its own user.
 */
export const sendSchema = z
  .object({
    email: z.boolean().optional().default(true),
    push: z.boolean().optional().default(true),
  })
  .strict();

/** POST /:id/payment — admin-recorded payment (no gateway). */
export const paymentSchema = z
  .object({
    status: z.enum(PAYMENT_STATUSES),
    amountPaid: money.optional(),
    method: z.preprocess(blankToNull, z.enum(PAYMENT_METHODS).nullable().optional()),
    reference: optText(120),
    paidAt: z.preprocess(blankToNull, z.coerce.date().nullable().optional()),
    note: optText(500),
  })
  .strict();

const newContactSchema = z
  .object({
    businessName: z.string().trim().min(2, "Business name must be at least 2 characters").max(120),
    contactName: optText(120),
    email: emailSchema,
    phone: optionalPhone,
    gstin,
    address: addressSchema.optional(),
  })
  .strict();

/** POST / — admin "Generate new bill". */
export const createSchema = z.object({
  customer: z.union([z.object({ userId: z.string().trim().min(1).max(64) }).strict(), newContactSchema]),
  items: requestLinesSchema.optional(),
  quote: quoteSchema.optional(),
});
