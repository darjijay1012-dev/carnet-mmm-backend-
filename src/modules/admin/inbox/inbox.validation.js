import { z } from "zod";

export const listSchema = z
  .object({
    tab: z.enum(["All", "Open", "Bulk", "Resolved"]).optional(),
    search: z.string().trim().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

export const sendMessageSchema = z.object({
  text: z.string().trim().min(1).max(4000),
  attachments: z
    .array(
      z.object({
        url: z.string().url(),
        type: z.enum(["image", "file"]).default("file"),
      }),
    )
    .optional()
    .default([]),
});

export const statusSchema = z.object({
  status: z.enum(["Open", "Resolved", "Bulk Inquiry"]),
});

export const quoteSchema = z.object({
  items: z
    .array(
      z.object({
        productId: z.string(),
        qty: z.number().int().positive(),
        negotiatedPrice: z.number().min(0),
      }),
    )
    .min(1),
  validUntil: z.string().optional(),
  notes: z.string().optional().default(""),
});

export const quickReplySchema = z.object({
  label: z.string().trim().min(1).max(80),
  text: z.string().trim().min(1).max(2000),
});
