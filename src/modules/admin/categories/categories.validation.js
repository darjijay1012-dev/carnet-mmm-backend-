import { z } from "zod";

// "" from an untouched form field means "not given", not "set to empty".
const blankToUndefined = (v) => (typeof v === "string" && v.trim() === "" ? undefined : v);

const name = z
  .string({ required_error: "Name is required", invalid_type_error: "Name must be text" })
  .trim()
  .min(1, "Name is required")
  .max(80, "Name must be 80 characters or fewer");

// Optional: the admin form has no slug field, so the service derives one from
// the name when it is left out (it used to be required, which made every
// "Add Category" / "Add Subcategory" fail with a bare "Required").
const slug = z.preprocess(
  blankToUndefined,
  z.string().trim().max(80, "Slug must be 80 characters or fewer").optional(),
);

const icon = z.preprocess(blankToUndefined, z.string().trim().max(500).nullable().optional());

export const createCategorySchema = z.object({
  name,
  icon,
  slug,
  active: z.boolean().optional().default(true),
  // Left out → appended after the existing categories.
  sortOrder: z.coerce.number().int().optional(),
});

export const updateCategorySchema = createCategorySchema.partial();

export const toggleSchema = z.object({ active: z.boolean({ required_error: "active is required" }) });

// API_SPEC documents `{ order }`; the admin panel posted `{ ids }`, so every
// drag-and-drop reorder failed. Accept both.
export const reorderSchema = z
  .object({
    order: z.array(z.string().min(1)).optional(),
    ids: z.array(z.string().min(1)).optional(),
  })
  .transform((v) => ({ order: v.order ?? v.ids ?? [] }))
  .refine((v) => v.order.length > 0, { message: "Send the category ids in their new order", path: ["order"] });

export const createSubcategorySchema = z.object({
  name,
  slug,
  active: z.boolean().optional().default(true),
  sortOrder: z.coerce.number().int().optional(),
  icon,
});

export const updateSubcategorySchema = createSubcategorySchema.partial();
