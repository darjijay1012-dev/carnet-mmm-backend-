import { z } from "zod";

const sectionPatch = z.record(z.any());

/**
 * The `payments` section is typed, unlike the other five.
 *
 * Those are stored as Mixed and validated as free-form records, which is how the
 * admin panel came to POST `codLimit`/`onlinePaymentsEnabled` for months while
 * the backend only ever read `codMaxOrder` — the writes were accepted and
 * silently ignored. Payments is the section where that failure mode is most
 * expensive (it decides whether the store can take money), so it gets a real
 * schema and unknown keys are rejected loudly.
 */
const paymentsPatch = z
  .object({
    mode: z.enum(["both", "cod_only", "prepaid_only"]).optional(),
    codMinOrder: z.coerce.number().int().nonnegative().optional(),
    // 0 = no ceiling.
    codMaxOrder: z.coerce.number().int().nonnegative().optional(),
    codDisabledMessage: z.string().trim().max(300).optional(),
    onlineDisabledMessage: z.string().trim().max(300).optional(),
    codBlockedPincodes: z.array(z.string().regex(/^\d{6}$/)).max(2000).optional(),
    razorpayEnabled: z.boolean().optional(),
    razorpayKeyId: z.string().trim().max(120).optional(),
    walletEnabled: z.boolean().optional(),
  })
  .strict()
  .refine(
    (v) =>
      v.codMaxOrder === undefined ||
      v.codMinOrder === undefined ||
      v.codMaxOrder === 0 ||
      v.codMaxOrder >= v.codMinOrder,
    { message: "codMaxOrder must be 0 (no ceiling) or greater than codMinOrder", path: ["codMaxOrder"] },
  );

export const updateSettingsSchema = z
  .object({
    general: sectionPatch.optional(),
    payments: paymentsPatch.optional(),
    shipping: sectionPatch.optional(),
    notifications: sectionPatch.optional(),
    tax: sectionPatch.optional(),
    advanced: sectionPatch.optional(),
  })
  .refine((v) => Object.values(v).some((s) => s !== undefined), "at least one section is required");

export const pincodeCheckSchema = z.object({
  pincode: z.string().regex(/^\d{6}$/, "pincode must be 6 digits"),
});
