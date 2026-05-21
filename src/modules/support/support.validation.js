import { z } from "zod";

export const createTicketSchema = z.object({
  subject: z.string().trim().min(3).max(160),
  category: z.enum(["delivery", "payment", "return", "feedback", "other"]),
  orderId: z.string().trim().min(1).optional().nullable(),
  message: z.string().trim().min(2).max(4000),
  attachments: z.array(z.string()).max(5).optional(),
});

export const replySchema = z.object({
  message: z.string().trim().min(1).max(4000),
  attachments: z.array(z.string()).max(5).optional(),
});
