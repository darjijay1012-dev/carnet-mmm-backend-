import { z } from "zod";
import { COURIER_KEYS } from "../../../services/couriers.js";

export const listSchema = z
  .object({
    zone: z.string().optional(),
    agent: z.string().optional(),
    status: z.enum(["All", "Packed", "Dispatched", "Out for Delivery", "Delivered"]).optional(),
    date: z.string().optional(),
    search: z.string().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

export const trackingSchema = z.object({
  status: z.enum(["Packed", "Dispatched", "Out for Delivery", "Delivered"]),
  awb: z.string().optional(),
  courier: z.enum(COURIER_KEYS).optional(),
  agent: z.string().optional(),
  eta: z.string().optional(),
});

export const assignSchema = z.object({ agentId: z.string().min(1) });
