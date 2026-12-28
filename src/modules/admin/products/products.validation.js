import { z } from "zod";

const variantSchema = z.object({
  // Sent back for a variant that already exists, so it keeps its identity:
  // carts and past orders point at it.
  id: z.string().trim().min(1).optional(),
  // "color" = one of the product's colours.
  type: z.string().trim().optional().default("variant"),
  value: z.string().trim().min(1, "Give every colour a name").max(40),
  priceOffset: z.number().default(0),
  // Its own price. Null or missing = the product's price (plus priceOffset).
  salePrice: z.number().positive().nullable().optional(),
  stock: z.number().int().min(0).default(0),
  sku: z.string().trim().nullable().optional(),
  colorHex: z
    .string()
    .trim()
    .regex(/^#[0-9a-fA-F]{6}$/, "Colour must look like #1A2B3C")
    .nullable()
    .optional(),
  images: z.array(z.string().url()).max(8).default([]),
});

const variantsSchema = z
  .array(variantSchema)
  .max(30, "At most 30 colours")
  .superRefine((list, ctx) => {
    const colors = list.filter((v) => v.type === "color");
    if (colors.length && colors.length !== list.length) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Colours can't be mixed with other kinds of variant" });
    }
    const seen = new Set();
    list.forEach((v, i) => {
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

export const createProductSchema = z.object({
  name: z.string().trim().min(1),
  brand: z.string().trim().min(1),
  sku: z.string().trim().min(1).optional(),
  category: z.string().trim().min(1),
  subcategory: z.string().trim().optional(),
  description: z.string().default(""),
  mrp: z.number().positive(),
  salePrice: z.number().positive(),
  stock: z.number().int().min(0).default(0),
  lowStockThreshold: z.number().int().min(0).default(5),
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
  imageUrl: z.string().url().optional(),
  images: z.array(z.string().url()).optional(),
  tags: z.array(z.string()).default([]),
  slug: z.string().trim().min(1),
  variants: variantsSchema.default([]),
});

export const updateProductSchema = createProductSchema.partial();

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
