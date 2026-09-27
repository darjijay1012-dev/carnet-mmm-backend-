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
  variants: z.array(variantSchema).default([]),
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
