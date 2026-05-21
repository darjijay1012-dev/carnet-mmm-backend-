import { z } from "zod";

export const inquirySchema = z.object({
  name: z.string().trim().min(2).max(120),
  institution: z.string().trim().max(160).optional().nullable(),
  productsNeeded: z.string().trim().min(3).max(2000),
  quantity: z.string().trim().max(40).optional().nullable(),
  requiredBy: z.coerce.date().optional().nullable(),
  phone: z.string().trim().regex(/^\+[1-9]\d{6,14}$/),
  email: z.string().trim().toLowerCase().email().optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});
