import { z } from "zod";

const variantSchema = z.object({
  type: z.string().trim().optional().default("variant"),
  value: z.string().trim().min(1),
  priceOffset: z.number().default(0),
  stock: z.number().int().min(0).default(0),
  sku: z.string().trim().optional(),
});

export const listProductsSchema = z
  .object({
    category: z.string().optional(),
    status: z.enum(["All", "Active", "Draft", "Out of Stock"]).optional(),
    search: z.string().trim().optional(),
    featured: z.coerce.boolean().optional(),
    lowStock: z.coerce.boolean().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    sort: z.string().optional(),
  })
  .passthrough();

// "" from an untouched form field means "not given"; null means "clear it".
const blankToUndefined = (v) => (typeof v === "string" && v.trim() === "" ? undefined : v);
const blankToNull = (v) => (typeof v === "string" && v.trim() === "" ? null : v);

const money = (label) =>
  z
    .number({ required_error: `${label} is required`, invalid_type_error: `${label} must be a number` })
    .finite(`${label} must be a number`)
    .positive(`${label} must be greater than 0`);

const count = (label) =>
  z
    .number({ invalid_type_error: `${label} must be a number` })
    .int(`${label} must be a whole number`)
    .min(0, `${label} can't be negative`);

const productFields = z.object({
  name: z
    .string({ required_error: "Product name is required" })
    .trim()
    .min(1, "Product name is required")
    .max(200, "Product name must be 200 characters or fewer"),
  brand: z.string({ required_error: "Brand is required" }).trim().min(1, "Brand is required").max(100),
  sku: z.preprocess(blankToUndefined, z.string().trim().max(64, "SKU must be 64 characters or fewer").nullable().optional()),
  // Category id, name or slug. A subcategory name is accepted too (CSV imports).
  category: z.string({ required_error: "Category is required" }).trim().min(1, "Category is required"),
  // Subcategory id, name or slug within the category; null / "" clears it.
  subcategory: z.preprocess(blankToNull, z.string().trim().nullable().optional()),
  description: z.preprocess((v) => (v === null ? "" : v), z.string().max(5000).default("")),
  mrp: money("MRP"),
  salePrice: money("Sale price"),
  stock: count("Stock").default(0),
  lowStockThreshold: count("Low stock threshold").default(5),
  // null clears the value (weight falls back to the store default, GST to the
  // default rate on the invoice).
  weightKg: z.number().min(0).max(1000).nullable().optional(),
  gstRate: z
    .number()
    .refine((v) => [0, 5, 12, 18, 28].includes(v), "GST rate must be 0, 5, 12, 18 or 28")
    .nullable()
    .optional(),
  hsnCode: z
    .string()
    .trim()
    .regex(/^(\d{4}|\d{6}|\d{8})$/, "HSN code must be 4, 6 or 8 digits")
    .nullable()
    .optional()
    .or(z.literal("").transform(() => null)),
  status: z.enum(["Active", "Draft", "Out of Stock"]).optional(),
  featured: z.boolean().default(false),
  bestSeller: z.boolean().default(false),
  newArrival: z.boolean().default(false),
  imageUrl: z.preprocess(blankToNull, z.string().url("Image URL is not valid").nullable().optional()),
  images: z.array(z.string().url("Image URL is not valid")).max(20, "A product can have at most 20 images").optional(),
  tags: z.array(z.string()).default([]),
  // Optional: derived from the name (and made unique) when left out. It used
  // to be required while the admin form treated it as optional, so creating a
  // product without typing a slug failed with a bare "Required".
  slug: z.preprocess(blankToUndefined, z.string().trim().max(120, "Slug must be 120 characters or fewer").optional()),
  variants: z.array(variantSchema).default([]),
});

const salePriceWithinMrp = (v, ctx) => {
  if (typeof v.mrp === "number" && typeof v.salePrice === "number" && v.salePrice > v.mrp) {
    ctx.addIssue({
      code: z.ZodIssueCode.custom,
      path: ["salePrice"],
      message: "Sale price can't be more than the MRP",
    });
  }
};

export const createProductSchema = productFields.superRefine(salePriceWithinMrp);

// When only one of the two prices changes, the service checks it against the
// stored other one.
export const updateProductSchema = productFields.partial().superRefine(salePriceWithinMrp);

export const bulkPatchSchema = z.object({
  ids: z.array(z.string()).min(1),
  patch: z
    .object({
      featured: z.boolean().optional(),
      bestSeller: z.boolean().optional(),
      newArrival: z.boolean().optional(),
      status: z.enum(["Active", "Draft", "Out of Stock"]).optional(),
    })
    .refine((p) => Object.keys(p).length > 0, "patch cannot be empty"),
});
