import { z } from "zod";

export const listSchema = z
  .object({
    position: z.enum(["All", "Home Hero", "Category", "Offers"]).optional(),
    active: z.coerce.boolean().optional(),
  })
  .passthrough();

export const createSchema = z.object({
  title: z.string().trim().min(1),
  imageUrl: z.string().url(),
  position: z.enum(["Home Hero", "Category", "Offers"]),
  startDate: z.string(),
  endDate: z.string(),
  active: z.boolean().optional().default(true),
  sortOrder: z.number().int().optional().default(0),
  deepLink: z.string().optional(),
});

export const updateSchema = createSchema.partial();
export const toggleSchema = z.object({ active: z.boolean() });
export const reorderSchema = z.object({ order: z.array(z.string()).min(1) });
