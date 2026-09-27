import env from "../../../config/env.js";
import Settings, { DEFAULT_SETTINGS } from "../models/settings.model.js";
import Zone from "../models/zone.model.js";
import { writeAudit } from "../models/auditLog.model.js";
import { lookupPincode } from "../../../services/pincode.service.js";
import { invalidate as invalidatePaymentPolicy } from "./paymentPolicy.js";
import { invalidate as invalidateStoreSettings, mergeSettings, pickKnown } from "./storeSettings.js";
import { verifyMailTransport, isMailConfigured } from "../../../services/mail.service.js";
import { isPushConfigured } from "../../../services/fcm.service.js";
import {
  isConfigured as isRazorpayConfigured,
  keyMode as razorpayKeyMode,
  testConnection as testRazorpayConnection,
} from "../../../services/razorpay.service.js";
import {
  getCredentials as getShiprocketCredentials,
  listPickupLocations,
  resetTokenCache as resetShiprocketToken,
  testConnection as testShiprocketConnection,
} from "../../../services/shiprocket.service.js";
import { seal } from "../../../utils/secretBox.js";

const ensureDoc = async () => {
  let doc = await Settings.findById("GLOBAL");
  if (!doc) doc = await Settings.create({ _id: "GLOBAL", ...DEFAULT_SETTINGS });
  return doc;
};

const maskKey = (id) => (id ? `${id.slice(0, 9)}…${id.slice(-4)}` : null);

/**
 * Integrations whose credentials live in the server environment (Render), not
 * in this document. Returned read-only so the panel can show what is actually
 * wired up instead of editable fields that nothing reads.
 */
const integrationStatus = async () => {
  const sr = await getShiprocketCredentials().catch(() => null);
  return {
  razorpay: {
    configured: isRazorpayConfigured(),
    mode: razorpayKeyMode(),
    keyId: maskKey(env.RAZORPAY_KEY_ID),
  },
    shiprocket: { configured: Boolean(sr), account: sr?.email ?? null, source: sr?.source ?? null },
    push: { configured: isPushConfigured() },
    mail: { configured: isMailConfigured() },
  };
};

/** Settings as the admin panel sees them: sealed secrets never leave the server. */
const view = async (doc) => {
  const out = mergeSettings(doc);
  const { shiprocketPasswordSealed, ...shipping } = out.shipping;
  out.shipping = { ...shipping, shiprocketPasswordSet: Boolean(shiprocketPasswordSealed) };
  return { ...out, integrations: await integrationStatus() };
};

export const get = async () => view((await ensureDoc()).toObject());

/** Turn write-only inputs into what is stored. Mutates and returns `patch`. */
const prepareSecrets = (patch) => {
  const sh = patch.shipping;
  if (!sh) return patch;
  if (sh.shiprocketDisconnect) {
    sh.shiprocketEmail = "";
    sh.shiprocketPasswordSealed = "";
  } else if (sh.shiprocketPassword) {
    sh.shiprocketPasswordSealed = seal(sh.shiprocketPassword);
  }
  delete sh.shiprocketPassword;
  delete sh.shiprocketDisconnect;
  return patch;
};

export const update = async (rawPatch, req) => {
  const patch = prepareSecrets(structuredClone(rawPatch));
  const doc = await ensureDoc();
  const before = {};
  for (const section of Object.keys(patch)) {
    before[section] = doc[section];
    // pickKnown drops keys older panels wrote (codEnabled, codLimit, …) so the
    // stored document converges on the current schema with every save.
    doc[section] = pickKnown(section, { ...(doc[section] ?? {}), ...patch[section] });
    doc.markModified(section);
  }
  await doc.save();
  // Drop cached copies immediately — otherwise a store owner who switches to
  // prepaid-only would watch COD orders keep arriving and conclude the toggle
  // is broken.
  invalidatePaymentPolicy();
  invalidateStoreSettings();
  if (patch.shipping) resetShiprocketToken();
  await writeAudit({
    req,
    action: "settings.update",
    resource: "settings",
    // Never write a password (or its sealed form) to the audit log.
    meta: {
      sections: Object.keys(rawPatch),
      changed: JSON.parse(
        JSON.stringify(rawPatch, (k, v) => (k === "shiprocketPassword" || k === "shiprocketPasswordSealed" ? "***" : v)),
      ),
    },
  });
  return view(doc.toObject());
};

export const shiprocketPickupLocations = async () => {
  try {
    return { ok: true, locations: await listPickupLocations() };
  } catch (err) {
    return { ok: false, error: err.message, locations: [] };
  }
};

export const testRazorpay = () => testRazorpayConnection();

/**
 * With `{ email, password }` in the body, tests those before they are saved
 * (the "Test" button next to unsaved credentials); otherwise the stored ones.
 */
export const testShiprocket = (body = {}) =>
  testShiprocketConnection(body.email && body.password ? { email: body.email, password: body.password } : null);

export const pincodeCheck = async ({ pincode }) => {
  const zone = await Zone.findOne({ pincodes: pincode, active: true }).lean();
  const locality = await lookupPincode(pincode);
  if (!zone) {
    return {
      pincode,
      serviceable: false,
      city: locality?.city ?? null,
      state: locality?.state ?? null,
      zone: null,
      charge: null,
      deliveryDays: null,
    };
  }
  return {
    pincode,
    serviceable: true,
    city: locality?.city ?? null,
    state: locality?.state ?? null,
    zone: { id: zone._id, letter: zone.letter, name: zone.name, coverage: zone.coverage },
    charge: zone.charge,
    deliveryDays: zone.deliveryDays,
    freeAbove: zone.freeAbove,
  };
};

/**
 * Open an SMTP connection and authenticate without sending anything. Worth a
 * button of its own: email OTP is the only way into a customer account, so
 * broken SMTP means nobody can log in, and the operator should be able to find
 * that out before a customer does.
 */
export const testSmtp = async () => verifyMailTransport();
