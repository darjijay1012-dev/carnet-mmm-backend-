import { z } from "zod";

/**
 * Every section is typed and strict.
 *
 * The sections are stored as Mixed, and the four that used to be free-form
 * records are how the admin panel came to POST keys (`codLimit`,
 * `onlinePaymentsEnabled`) that the backend never read — accepted, stored and
 * silently ignored. Unknown keys are now rejected, so a drift between the
 * panel and this file fails loudly with the key's name instead.
 *
 * The admin panel sends only the fields that changed, so each field is
 * optional. Keep these in step with DEFAULT_SETTINGS (settings.model.js) and
 * carnet_mmm_admin/lib/api/settings.ts.
 */

const money = z.coerce.number().nonnegative().max(10_000_000);
const shortText = (max) => z.string().trim().max(max);

const generalPatch = z
  .object({
    storeName: shortText(80).min(1, "Store name is required").optional(),
    legalName: shortText(120).optional(),
    storeEmail: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => v === "" || z.string().email().safeParse(v).success, "Enter a valid store email")
      .optional(),
    storePhone: shortText(30).optional(),
    storeAddress: shortText(200).optional(),
    website: z
      .string()
      .trim()
      .refine((v) => v === "" || /^https?:\/\/[^\s/$.?#].[^\s]*$/i.test(v), "Enter a full URL, e.g. https://example.com")
      .optional(),
    // One element per printed invoice line.
    addressLines: z.array(shortText(120)).max(4).optional(),
    authorisedSignatory: shortText(80).optional(),
    maintenanceMode: z.boolean().optional(),
    maintenanceMessage: shortText(300).optional(),
  })
  .strict();

const paymentsPatch = z
  .object({
    mode: z.enum(["both", "cod_only", "prepaid_only"]).optional(),
    codMinOrder: z.coerce.number().int().nonnegative().optional(),
    // 0 = no ceiling.
    codMaxOrder: z.coerce.number().int().nonnegative().optional(),
    codDisabledMessage: shortText(300).optional(),
    onlineDisabledMessage: shortText(300).optional(),
    codBlockedPincodes: z.array(z.string().trim().regex(/^\d{6}$/, "Pincodes must be 6 digits")).max(2000).optional(),
    razorpayEnabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.codMaxOrder === undefined ||
      v.codMinOrder === undefined ||
      v.codMaxOrder === 0 ||
      v.codMaxOrder >= v.codMinOrder,
    { message: "COD maximum must be 0 (no ceiling) or at least the COD minimum", path: ["codMaxOrder"] },
  );

const dimension = (max) => z.coerce.number().positive().max(max);

const shippingPatch = z
  .object({
    chargeMode: z.enum(["weight", "flat"]).optional(),
    deliveryFee: money.optional(),
    ratePerKgInState: money.optional(),
    ratePerKgOutOfState: money.optional(),
    // 0 = charge the exact weight, no rounding up.
    weightSlabKg: z.coerce.number().nonnegative().max(100).optional(),
    defaultProductWeightKg: z.coerce.number().nonnegative().max(1000).optional(),
    // 0 = free delivery is off.
    freeShippingThreshold: money.optional(),
    shiprocketEnabled: z.boolean().optional(),
    shiprocketEmail: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => v === "" || z.string().email().safeParse(v).success, "Enter the email you log in to Shiprocket with")
      .optional(),
    // Write-only. Sealed by settings.service into shiprocketPasswordSealed.
    shiprocketPassword: z.string().min(1).max(200).optional(),
    // Forget the stored Shiprocket login (env credentials, if any, apply again).
    shiprocketDisconnect: z.literal(true).optional(),
    pickupLocation: shortText(100).optional(),
    autoCreateOn: z.enum(["placed", "confirmed", "off"]).optional(),
    autoAssignAwb: z.boolean().optional(),
    autoSchedulePickup: z.boolean().optional(),
    autoSyncTracking: z.boolean().optional(),
    cancelOnShiprocket: z.boolean().optional(),
    parcelWeightKg: dimension(100).optional(),
    parcelLengthCm: dimension(300).optional(),
    parcelBreadthCm: dimension(300).optional(),
    parcelHeightCm: dimension(300).optional(),
  })
  .strict();

const notificationsPatch = z
  .object({
    orderConfirmationEmail: z.boolean().optional(),
    lowStockAlertEmail: z.boolean().optional(),
  })
  .strict();

const taxPatch = z
  .object({
    gstEnabled: z.boolean().optional(),
    gstNumber: z
      .string()
      .trim()
      .toUpperCase()
      .refine(
        (v) => v === "" || /^\d{2}[A-Z]{5}\d{4}[A-Z][1-9A-Z]Z[0-9A-Z]$/.test(v),
        "GSTIN must be 15 characters, e.g. 24ABCDE1234F1Z5",
      )
      .optional(),
    defaultGstRate: z.coerce.number().refine((v) => [0, 5, 12, 18, 28].includes(v), "GST rate must be 0, 5, 12, 18 or 28").optional(),
    homeState: shortText(60).min(1, "Home state is required").optional(),
  })
  .strict();

const advancedPatch = z
  .object({
    auditLogEnabled: z.boolean().optional(),
    // Per user (or IP) per minute across the whole API. Floor keeps a typo
    // from locking every customer out of the app.
    apiRateLimit: z.coerce.number().int().min(30, "Rate limit must be at least 30").max(10_000).optional(),
  })
  .strict();

export const updateSettingsSchema = z
  .object({
    general: generalPatch.optional(),
    payments: paymentsPatch.optional(),
    shipping: shippingPatch.optional(),
    notifications: notificationsPatch.optional(),
    tax: taxPatch.optional(),
    advanced: advancedPatch.optional(),
  })
  .strict()
  .refine((v) => Object.values(v).some((s) => s !== undefined), "at least one section is required");

export const shiprocketTestSchema = z
  .object({ email: z.string().trim().email().optional(), password: z.string().min(1).max(200).optional() })
  .strict()
  .default({});

export const pincodeCheckSchema = z.object({
  pincode: z.string().regex(/^\d{6}$/, "pincode must be 6 digits"),
});
