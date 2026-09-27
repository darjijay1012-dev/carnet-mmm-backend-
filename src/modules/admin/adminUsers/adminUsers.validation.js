import { z } from "zod";
import { ADMIN_ROLES, ALL_PERMISSION_KEYS } from "../admin.permissions.js";

const role = z.enum(ADMIN_ROLES);
const permissions = z
  .array(z.string())
  .max(ALL_PERMISSION_KEYS.length)
  .refine((keys) => keys.every((k) => ALL_PERMISSION_KEYS.includes(k)), "Unknown permission key");
const password = z.string().min(8, "Password must be at least 8 characters").max(128);
// "" clears the phone; omitted leaves it unchanged.
const phone = z.string().trim().max(20).optional().nullable();

export const listSchema = z
  .object({
    role: z.union([role, z.literal("All")]).optional(),
    // z.coerce.boolean() turns the string "false" into true.
    active: z
      .enum(["true", "false"])
      .transform((v) => v === "true")
      .optional(),
    search: z.string().trim().max(100).optional(),
    page: z.coerce.number().int().positive().optional(),
    limit: z.coerce.number().int().positive().max(100).optional(),
  })
  .passthrough();

export const createSchema = z.object({
  name: z.string().trim().min(1, "Name is required").max(80),
  email: z.string().trim().toLowerCase().email("Enter a valid email"),
  phone,
  role,
  // Omitted or empty = the role's preset.
  permissions: permissions.optional(),
  // Optional: set a password now instead of (or as well as) the invite link.
  password: password.optional(),
  sendInvite: z.boolean().optional().default(true),
});

export const updateSchema = z
  .object({
    name: z.string().trim().min(1).max(80).optional(),
    email: z.string().trim().toLowerCase().email("Enter a valid email").optional(),
    phone,
    role: role.optional(),
    permissions: permissions.optional(),
    // Sets a new password for this admin and signs them out everywhere.
    password: password.optional(),
    active: z.boolean().optional(),
    avatarUrl: z.string().url().optional().nullable(),
  })
  .strict();

export const statusSchema = z.object({ active: z.boolean() });
