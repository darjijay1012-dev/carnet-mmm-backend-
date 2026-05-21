import { z } from "zod";

export const verifyPaymentSchema = z.object({
  orderId: z.string().trim().min(1),
  razorpayOrderId: z.string().trim().min(1),
  razorpayPaymentId: z.string().trim().min(1),
  razorpaySignature: z.string().trim().min(1),
});

export const codConfirmSchema = z.object({
  orderId: z.string().trim().min(1),
  agreed: z.literal(true),
});

export const cancelPaymentSchema = z.object({
  orderId: z.string().trim().min(1),
  reason: z.string().trim().max(120).optional(),
});
