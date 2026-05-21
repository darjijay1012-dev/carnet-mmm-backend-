import { z } from "zod";

export const presignSchema = z.object({
  purpose: z.enum(["review", "return", "ticket", "avatar"]),
  contentType: z.enum(["image/jpeg", "image/png", "image/webp"]),
  size: z.coerce.number().int().positive().max(4 * 1024 * 1024),
});
