import { z } from "zod";

export const quoteSchema = z.object({
  addressId: z.string().trim().min(1),
  couponCode: z.string().trim().optional().nullable(),
});

export const placeOrderSchema = z.object({
  addressId: z.string().trim().min(1),
  couponCode: z.string().trim().optional().nullable(),
  payment: z.object({
    method: z.enum(["online", "cod"]),
  }),
});

export const listOrdersSchema = z.object({
  status: z
    .enum(["all", "active", "delivered", "cancelled", "returns"])
    .default("all"),
  cursor: z.string().optional(),
  limit: z.coerce.number().int().min(1).max(50).default(20),
});

export const cancelOrderSchema = z.object({
  reason: z.string().trim().min(2).max(80),
  notes: z.string().trim().max(500).optional().nullable(),
});

// Builds before 2026-09-27 sent `{ itemIds: [productId], description }`, which
// never matched this schema and failed every return with a bare "Required".
// Those installs are still in the field, so the legacy shape is translated
// here; the controller resolves each id against the order and fills in qty.
const legacyReturnBody = (body) => {
  if (!body || typeof body !== "object" || Array.isArray(body)) return body;
  const out = { ...body };
  if (!out.items && Array.isArray(out.itemIds)) {
    out.items = out.itemIds.map((id) => ({ orderItemId: id }));
  }
  if (out.notes == null && typeof out.description === "string") out.notes = out.description;
  delete out.itemIds;
  delete out.description;
  return out;
};

export const requestReturnSchema = z.preprocess(
  legacyReturnBody,
  z.object({
    items: z
      .array(
        z.object({
          orderItemId: z.string().trim().min(1),
          // Omitted = return the full ordered quantity of that line.
          qty: z.coerce.number().int().min(1).optional(),
        }),
      )
      .min(1, "Select at least one item to return"),
    reason: z.string().trim().min(2, "Choose a reason for the return").max(80),
    notes: z.string().trim().max(1000).optional().nullable(),
    photos: z.array(z.string().url()).max(4).optional(),
  }),
);
