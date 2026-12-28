import { z } from "zod";
import { HEX } from "../../product/backdrop.js";
import { GROUP_STYLES } from "../../product/variants.js";

const hexSchema = z
  .string()
  .trim()
  .regex(HEX, "Colour must look like #1A2B3C")
  .nullable()
  .optional();
const photosSchema = z.array(z.string().url()).max(8);

const variantSchema = z
  .object({
    // Sent back for a variant that already exists, so it keeps its identity:
    // carts and past orders point at it.
    id: z.string().trim().min(1).optional(),
    // "option" = one combination of the product's choices, named by `options`
    // ({ size: "A4", color: "Red" }). "color" = the older colours-only kind,
    // named by `value` and carrying its own swatch and photos.
    type: z.string().trim().optional().default("variant"),
    value: z.string().trim().max(40).optional(),
    options: z.record(z.string(), z.string().trim().min(1).max(40)).optional(),
    priceOffset: z.number().default(0),
    // Its own price. Null or missing = the product's price (plus priceOffset).
    salePrice: z.number().positive().nullable().optional(),
    mrp: z.number().positive().nullable().optional(),
    stock: z.number().int().min(0).default(0),
    sku: z.string().trim().nullable().optional(),
    colorHex: hexSchema,
    images: photosSchema.default([]),
  })
  .superRefine((v, ctx) => {
    if (v.type !== "option" && !v.value) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["value"], message: "Give every colour a name" });
    }
    if (v.type === "option" && !Object.keys(v.options ?? {}).length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ["options"], message: "Say which size, colour… this is" });
    }
  });

const keySchema = z.string().trim().regex(/^[a-z][a-z0-9_]{0,20}$/);
const noteSchema = z.string().trim().max(120, "Keep the explanation under 120 letters").optional();

/** What the customer writes themselves: "Name to print". */
const textFieldsSchema = z
  .array(
    z.object({
      key: keySchema,
      label: z.string().trim().min(1, "Say what the customer should write").max(30),
      note: noteSchema,
      required: z.boolean().default(true),
      max: z.number().int().min(1).max(100).default(30),
    }),
  )
  .max(5, "At most 5 things for the customer to write")
  .refine((list) => new Set(list.map((f) => f.key)).size === list.length && new Set(list.map((f) => f.label.toLowerCase())).size === list.length, {
    message: "The same thing to write is there twice",
  });

/** What there is to choose: Size (A4, A5), Lines (Single line…), Colour (Red…). */
const optionGroupsSchema = z
  .array(
    z.object({
      key: keySchema,
      label: z.string().trim().min(1, "Give the choice a name").max(30),
      style: z.enum(GROUP_STYLES).nullable().optional(),
      note: noteSchema,
      values: z
        .array(z.object({ value: z.string().trim().min(1).max(40), hex: hexSchema, images: photosSchema.default([]) }))
        .min(1)
        .max(60, "At most 60 of each"),
    }),
  )
  .max(8, "At most 8 kinds of choice")
  .superRefine((groups, ctx) => {
    const repeated = (list) => list.find((x, i) => list.findIndex((y) => y.toLowerCase() === x.toLowerCase()) !== i);
    if (repeated(groups.map((g) => g.key)) || repeated(groups.map((g) => g.label))) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "The same kind of choice is there twice" });
    }
    groups.forEach((g, i) => {
      const twice = repeated(g.values.map((v) => v.value));
      if (twice) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, "values"], message: `"${twice}" is listed twice` });
      }
    });
  });

const variantsSchema = z
  .array(variantSchema)
  .max(250, "That is more than 250 different items. Untick a few sizes or colours.")
  .superRefine((list, ctx) => {
    if (new Set(list.map((v) => v.type)).size > 1 && list.some((v) => v.type === "option" || v.type === "color")) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Different kinds of variant can't be mixed" });
    }
    const seen = new Set();
    list.forEach((v, i) => {
      if (v.type === "option" || !v.value) return; // checked against the groups in the service
      const key = v.value.toLowerCase();
      if (seen.has(key)) {
        ctx.addIssue({ code: z.ZodIssueCode.custom, path: [i, "value"], message: `"${v.value}" is listed twice` });
      }
      seen.add(key);
    });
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
  // Colour behind the photo on the colourful product page; null = automatic.
  backdrop: hexSchema,
  tags: z.array(z.string()).default([]),
  // Optional: derived from the name (and made unique) when left out. It used
  // to be required while the admin form treated it as optional, so creating a
  // product without typing a slug failed with a bare "Required".
  slug: z.preprocess(blankToUndefined, z.string().trim().max(120, "Slug must be 120 characters or fewer").optional()),
  // book, pen, paper, art, other: decides which choices the form offers.
  kind: z.string().trim().max(20).nullable().optional(),
  optionGroups: optionGroupsSchema.optional(),
  textFields: textFieldsSchema.optional(),
  variants: variantsSchema.default([]),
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

/** A colour for each of many products at once ("pick them from the photos"). */
export const backdropsSchema = z.object({
  items: z
    .array(z.object({ id: z.string().min(1), backdrop: z.string().trim().regex(HEX, "Colour must look like #1A2B3C") }))
    .min(1)
    .max(200),
});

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
