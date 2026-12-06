import { z } from "zod";

const blankToNull = (v) => (typeof v === "string" && v.trim() === "" ? null : v);

/**
 * "+91 98765 43210", "098765 43210", "919876543210", "9876543210" → "+919876543210".
 * Anything already E.164 is kept. Returns the input unchanged when it cannot be
 * normalised, so the regex below rejects it with a clear message.
 */
export const normalizePhone = (p) => {
  if (typeof p !== "string") return p;
  const s = p.trim().replace(/[\s().-]/g, "");
  if (/^\d{10}$/.test(s)) return `+91${s}`;
  if (/^0\d{10}$/.test(s)) return `+91${s.slice(1)}`;
  if (/^91\d{10}$/.test(s)) return `+${s}`;
  return s;
};

export const phoneSchema = z
  .string()
  .transform(normalizePhone)
  .pipe(z.string().regex(/^\+[1-9]\d{6,14}$/, "Enter a valid phone number, e.g. +919876543210"));

export const optionalPhone = z.preprocess(blankToNull, phoneSchema.nullable().optional());

export const emailSchema = z.string().trim().toLowerCase().email("Enter a valid email address").max(160);

/**
 * One requested line: exactly one of a catalogue product, a category from the
 * catalogue or a free-text product name.
 */
export const requestLineSchema = z
  .object({
    productId: z.preprocess(blankToNull, z.string().trim().min(1).max(64).nullable().optional()),
    categoryId: z.preprocess(blankToNull, z.string().trim().min(1).max(64).nullable().optional()),
    customName: z.preprocess(
      blankToNull,
      z.string().trim().min(2, "Product name must be at least 2 characters").max(120).nullable().optional(),
    ),
    qty: z.coerce.number().int("Quantity must be a whole number").min(1, "Quantity must be at least 1").max(100_000),
  })
  .superRefine((v, ctx) => {
    const given = [v.productId, v.categoryId, v.customName].filter(Boolean).length;
    if (given !== 1) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: [v.productId ? "productId" : "categoryId"],
        message: "Each line needs exactly one of a product, a category or a product name",
      });
    }
  });

export const requestLinesSchema = z
  .array(requestLineSchema)
  .min(1, "Add at least one item")
  .max(50, "At most 50 items per request");

/** POST /v1/bulk-requests */
export const createRequestSchema = z.object({
  businessName: z.string().trim().min(2, "Business name must be at least 2 characters").max(120),
  email: emailSchema,
  phone: optionalPhone,
  items: requestLinesSchema,
  notes: z.preprocess(blankToNull, z.string().trim().max(1000).nullable().optional()),
});
