import { z } from "zod";

// Pre-signed PUT URL request. The browser uploads the file directly to S3 using
// the returned uploadUrl; the backend never receives the file bytes.
export const presignSchema = z.object({
  fileName: z.string().trim().min(1).max(200),
  fileType: z
    .string()
    .trim()
    .regex(/^image\//, "fileType must be an image/* MIME type"),
  productId: z.string().trim().min(1),
});

// Delete by public URL (the admin stores URLs, not keys).
export const deleteByUrlSchema = z.object({
  imageUrl: z.string().trim().url(),
});
