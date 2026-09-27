import { z } from "zod";

// Status accepts DB codes and legacy display labels; the service normalises.
export const listSchema = z
  .object({
    status: z.string().trim().max(32).optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

// Older panels sent refundAmount/refundMethod at approval; still accepted, unused.
export const approveSchema = z
  .object({
    schedulePickup: z.boolean().optional().default(false),
    note: z.string().trim().max(300).optional(),
    refundAmount: z.number().optional(),
    refundMethod: z.string().optional(),
  })
  .default({});

export const rejectSchema = z.object({ reason: z.string().trim().min(1) });

export const pickupSchema = z.discriminatedUnion("method", [
  z.object({ method: z.literal("shiprocket") }),
  z.object({
    method: z.literal("manual"),
    courier: z.string().trim().min(1),
    awb: z.string().trim().min(3, "Enter the tracking number").max(60),
  }),
]);

export const receivedSchema = z.object({ restock: z.boolean().optional().default(true) }).default({});

export const refundSchema = z.object({
  amount: z.number().positive(),
  // Omitted: Razorpay for a paid online order, manual otherwise.
  method: z.enum(["razorpay", "manual"]).optional(),
  // UPI / bank transfer reference for a manual refund.
  reference: z.string().trim().max(100).optional(),
  idempotencyKey: z.string().optional(),
});
