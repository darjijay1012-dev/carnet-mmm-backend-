import { z } from "zod";

const e164 = z.string().trim().regex(/^\+[1-9]\d{6,14}$/);
const pincode = z.string().trim().regex(/^\d{6}$/);

export const addressBodySchema = z.object({
  type: z.enum(["home", "work", "other"]).default("home"),
  name: z.string().trim().min(2).max(80),
  phone: e164,
  line1: z.string().trim().min(3).max(160),
  line2: z.string().trim().max(160).optional().nullable(),
  landmark: z.string().trim().max(120).optional().nullable(),
  city: z.string().trim().min(1).max(80),
  state: z.string().trim().min(1).max(80),
  pincode,
  latitude: z.coerce.number().min(-90).max(90).optional().nullable(),
  longitude: z.coerce.number().min(-180).max(180).optional().nullable(),
  isDefault: z.boolean().optional(),
});

export const addressUpdateSchema = addressBodySchema.partial();

export const reverseGeocodeSchema = z.object({
  lat: z.coerce.number().min(-90).max(90),
  lng: z.coerce.number().min(-180).max(180),
});

export const pincodeParamSchema = z.object({
  pincode,
});
