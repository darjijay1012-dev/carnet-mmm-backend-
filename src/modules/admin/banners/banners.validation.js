import { z } from "zod";
import { BANNER_LAYOUTS, BANNER_PLACEMENTS } from "../../coupon/offer.model.js";
import { HEX } from "../../product/backdrop.js";

// Where a banner is shown. These are the placements the storefront actually
// reads: `home_hero` and `home_promo` on the home screen, `offers` on the
// Offers page. Keep in step with the admin panel's BannerPlacement union.
const placement = z.enum(BANNER_PLACEMENTS);

export const listSchema = z
  .object({
    placement: z.union([placement, z.literal("All")]).optional(),
    active: z.coerce.boolean().optional(),
  })
  .passthrough();

const hex = z.string().trim().regex(HEX, "Colour must look like #1A2B3C");

const lookSchema = z
  .object({
    background: hex,
    shape: hex,
    star: hex.nullable(),
    button: hex.nullable(),
    picture: z.enum(["cutout", "photo"]),
  })
  .partial()
  .strict();

const layout = z.enum(BANNER_LAYOUTS);

/** "Show this now": a certain banner, or whichever of one layout there is. */
export const useSchema = z
  .object({ layout: layout.optional(), id: z.string().trim().min(1).optional() })
  .refine((v) => v.layout || v.id, { message: "Say which banner to show" });

export const createSchema = z.object({
  title: z.string().trim().min(1),
  subtitle: z.string().trim().max(200).optional().nullable(),
  tag: z.string().trim().max(40).optional().nullable(),
  // Optional — a banner with no image shows as a text hero in the app.
  imageUrl: z.string().url().optional().nullable(),
  ctaText: z.string().trim().max(40).optional().nullable(),
  // A deep link or in-app path ("/products/123"), so not a strict URL.
  ctaUrl: z.string().trim().max(500).optional().nullable(),
  placement,
  theme: z.string().trim().max(40).optional().nullable(),
  layout: layout.optional(),
  look: lookSchema.optional().nullable(),
  active: z.boolean().optional().default(true),
  // The evergreen banner for this slot: shown only while no campaign is live.
  isDefault: z.boolean().optional().default(false),
  // Left out → in front of the others, so what was just made is what shows.
  sortOrder: z.number().int().optional(),
  startsAt: z.string().optional().nullable(),
  expiresAt: z.string().optional().nullable(),
});

export const updateSchema = createSchema.partial();
export const toggleSchema = z.object({ active: z.boolean() });
// API_SPEC documents `{ order }`; older admin builds posted `{ ids }`. Accept both.
export const reorderSchema = z
  .object({
    order: z.array(z.string().min(1)).optional(),
    ids: z.array(z.string().min(1)).optional(),
  })
  .transform((v) => ({ order: v.order ?? v.ids ?? [] }))
  .refine((v) => v.order.length > 0, { message: "Send the banner ids in their new order", path: ["order"] });
