import { z } from "zod";

/**
 * Lowercase on purpose: the Inbox is backed by SupportTicket, whose statuses
 * are lowercase, and the admin client already sends them that way.
 */
export const listSchema = z
  .object({
    status: z.enum(["all", "open", "pending", "resolved", "closed"]).optional(),
    category: z
      .enum(["all", "delivery", "payment", "return", "feedback", "other"])
      .optional(),
    search: z.string().trim().max(120).optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

export const sendMessageSchema = z.object({
  // The admin client posts `body`; older callers post `text`. Accept either so
  // a reply is never rejected over the field name.
  text: z.string().trim().min(1).max(4000).optional(),
  body: z.string().trim().min(1).max(4000).optional(),
  attachments: z
    .array(
      z.object({
        url: z.string().url(),
        type: z.enum(["image", "file"]).default("file"),
      }),
    )
    .optional()
    .default([]),
}).refine((v) => Boolean(v.text ?? v.body), {
  message: "A reply cannot be empty",
  path: ["body"],
});

export const statusSchema = z.object({
  status: z.enum(["open", "pending", "resolved", "closed"]),
});

export const quickReplySchema = z.object({
  label: z.string().trim().min(1).max(80),
  text: z.string().trim().min(1).max(2000),
});
