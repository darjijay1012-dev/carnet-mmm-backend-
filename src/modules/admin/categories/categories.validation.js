import { z } from "zod";

export const createCategorySchema = z.object({
  name: z.string().trim().min(1),
  icon: z.string().optional(),
  slug: z.string().trim().min(1),
  active: z.boolean().optional().default(true),
  sortOrder: z.number().int().optional().default(0),
});

export const updateCategorySchema = createCategorySchema.partial();

export const toggleSchema = z.object({ active: z.boolean() });

export const reorderSchema = z.object({ order: z.array(z.string()).min(1) });

export const createSubcategorySchema = z.object({
  name: z.string().trim().min(1),
  slug: z.string().trim().min(1),
  active: z.boolean().optional().default(true),
  sortOrder: z.number().int().optional().default(0),
  icon: z.string().optional(),
});

export const updateSubcategorySchema = createSubcategorySchema.partial();
