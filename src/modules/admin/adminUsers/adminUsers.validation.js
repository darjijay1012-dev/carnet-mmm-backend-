import { z } from "zod";

export const listSchema = z
  .object({
    role: z.enum(["All", "Super Admin", "Admin", "Delivery Agent"]).optional(),
    active: z.coerce.boolean().optional(),
    search: z.string().optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

export const createSchema = z.object({
  name: z.string().trim().min(1),
  email: z.string().trim().toLowerCase().email(),
  phone: z.string().trim().optional(),
  role: z.enum(["Super Admin", "Admin", "Delivery Agent"]),
  permissions: z.array(z.string()).default([]),
  password: z.string().min(8).max(128).optional(),
});

export const updateSchema = z.object({
  name: z.string().trim().min(1).optional(),
  phone: z.string().trim().optional(),
  role: z.enum(["Super Admin", "Admin", "Delivery Agent"]).optional(),
  permissions: z.array(z.string()).optional(),
  avatarUrl: z.string().url().optional(),
});

export const statusSchema = z.object({ active: z.boolean() });
