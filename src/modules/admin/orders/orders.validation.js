import { z } from "zod";
import { COURIER_KEYS } from "../../../services/couriers.js";
import { ADMIN_ORDER_STATUSES } from "../admin.mappers.js";

export const listOrdersSchema = z
  .object({
    status: z.union([z.enum(ADMIN_ORDER_STATUSES), z.literal("All")]).optional(),
    search: z.string().trim().optional(),
    type: z.enum(["regular", "bulk"]).optional(),
    dateFrom: z.string().datetime().optional().or(z.string().date().optional()),
    dateTo: z.string().datetime().optional().or(z.string().date().optional()),
    paymentMethod: z.enum(["UPI", "Card", "COD", "Wallet", "All"]).optional(),
    city: z.string().trim().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
    sort: z.string().optional(),
  })
  .passthrough();

export const updateStatusSchema = z.object({
  status: z.enum(ADMIN_ORDER_STATUSES),
  awb: z.string().trim().optional(),
  // Constrained to the registry so a typo can't produce an order whose
  // tracking link silently resolves to nothing.
  courier: z.enum(COURIER_KEYS).optional(),
  agent: z.string().trim().optional(),
  note: z.string().trim().optional(),
  // Expected delivery date the customer sees in the app (YYYY-MM-DD, from the
  // admin's date picker). The app shows no delivery date until this is set.
  eta: z
    .string()
    .trim()
    .regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD")
    .refine((v) => !Number.isNaN(Date.parse(v)), "Invalid date")
    .optional(),
});

export const internalNoteSchema = z.object({
  internalNote: z.string().max(2000),
});

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(1),
  refund: z.boolean().optional().default(false),
});

export const exportSchema = z.object({
  type: z.enum(["regular", "bulk"]).optional(),
  search: z.string().trim().optional(),
  status: z.union([z.enum(ADMIN_ORDER_STATUSES), z.literal("All")]).optional(),
  dateFrom: z.string().optional(),
  dateTo: z.string().optional(),
  paymentMethod: z.enum(["UPI", "Card", "COD", "Wallet", "All"]).optional(),
  city: z.string().optional(),
});

export const bulkStatusSchema = z.object({
  ids: z.array(z.string().trim().min(1)).min(1).max(500),
  status: z.enum(ADMIN_ORDER_STATUSES),
  note: z.string().trim().max(500).optional(),
});

export const invoiceEmailSchema = z.object({
  // Empty/omitted → the customer's account email.
  to: z
    .string()
    .trim()
    .max(254)
    .optional()
    .nullable()
    .transform((v) => (v ? v.toLowerCase() : undefined))
    .refine((v) => v === undefined || z.string().email().safeParse(v).success, "Enter a valid email address"),
  message: z.string().trim().max(1000).optional().nullable(),
});

export const shipmentActionSchema = z.object({ action: z.enum(["create", "pickup", "label"]) });
