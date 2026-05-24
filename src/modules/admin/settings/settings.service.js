import Settings, { DEFAULT_SETTINGS } from "../models/settings.model.js";
import Zone from "../models/zone.model.js";
import { writeAudit } from "../models/auditLog.model.js";
import { lookupPincode } from "../../../services/pincode.service.js";

const ensureDoc = async () => {
  let doc = await Settings.findById("GLOBAL");
  if (!doc) doc = await Settings.create({ _id: "GLOBAL", ...DEFAULT_SETTINGS });
  return doc;
};

const merged = (doc) => {
  const out = {};
  for (const k of Object.keys(DEFAULT_SETTINGS)) {
    out[k] = { ...DEFAULT_SETTINGS[k], ...(doc[k] ?? {}) };
  }
  return out;
};

const redact = (settings) => {
  const out = JSON.parse(JSON.stringify(settings));
  // Mask secrets when reading
  if (out.payments?.razorpayKeyId) {
    out.payments.razorpayKeyId = `${String(out.payments.razorpayKeyId).slice(0, 8)}…`;
  }
  if (out.shipping?.shiprocketToken) out.shipping.shiprocketToken = "***";
  if (out.notifications?.fcmServerKey) out.notifications.fcmServerKey = "***";
  return out;
};

export const get = async () => {
  const doc = await ensureDoc();
  return redact(merged(doc.toObject()));
};

export const update = async (patch, req) => {
  const doc = await ensureDoc();
  for (const section of Object.keys(patch)) {
    doc[section] = { ...(doc[section] ?? {}), ...patch[section] };
    doc.markModified(section);
  }
  await doc.save();
  await writeAudit({ req, action: "settings.update", resource: "settings", meta: { sections: Object.keys(patch) } });
  return redact(merged(doc.toObject()));
};

export const testRazorpay = async () => {
  const doc = await ensureDoc();
  const { razorpayKeyId } = doc.payments ?? {};
  if (!razorpayKeyId) return { ok: false, error: "razorpayKeyId not configured" };
  // Real impl: ping Razorpay /orders with a 1-rupee test. Stubbed here.
  return { ok: true, message: "Credentials look reachable (stub)" };
};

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

export const testShiprocket = async () => {
  const doc = await ensureDoc();
  const { shiprocketToken } = doc.shipping ?? {};
  if (!shiprocketToken) return { ok: false, error: "shiprocketToken not configured" };
  return { ok: true, message: "Token present (stub)" };
};
