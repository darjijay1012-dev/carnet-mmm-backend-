import env from "../../../config/env.js";
import Settings, { DEFAULT_SETTINGS } from "../models/settings.model.js";

/**
 * The single authority on which payment methods a customer may use.
 *
 * Everything that has an opinion about COD — GET /v1/config, POST
 * /v1/checkout/quote and POST /v1/orders — reads it from here. Before this
 * existed, the admin panel wrote `Settings.payments` while the app read
 * `AppConfig.limits.codLimit`, two stores that were never synced, so nothing
 * the store owner toggled ever reached checkout.
 *
 * Adding a fourth consumer means calling resolvePaymentPolicy, never
 * re-reading Settings and re-deriving the rules.
 */

const CACHE_TTL_MS = 60 * 1000;
let cache = { at: 0, value: null };

export const invalidate = () => {
  cache = { at: 0, value: null };
};

export const getPaymentSettings = async () => {
  if (cache.value && Date.now() - cache.at < CACHE_TTL_MS) return cache.value;
  const doc = await Settings.findById("GLOBAL").lean();
  const value = { ...DEFAULT_SETTINGS.payments, ...(doc?.payments ?? {}) };
  cache = { at: Date.now(), value };
  return value;
};

const inr = (n) => `₹${Number(n ?? 0).toLocaleString("en-IN")}`;

/**
 * Resolve what this particular checkout may use.
 *
 * `orderTotal` is optional: pass null to evaluate only the rules that do not
 * depend on an amount (mode, pincode, gateway configuration). Order placement
 * uses that form for an early check, before the cart has been priced and before
 * any stock is decremented.
 */
export const resolvePaymentPolicy = async ({ orderTotal = null, pincode = null } = {}) => {
  const s = await getPaymentSettings();
  const mode = s.mode ?? "both";
  const hasAmount = orderTotal !== null && orderTotal !== undefined;

  // First failing rule wins, so the message the customer sees names the actual
  // reason rather than a generic "unavailable".
  let codReason = null;
  if (mode === "prepaid_only") {
    codReason = s.codDisabledMessage;
  } else if (hasAmount && s.codMinOrder > 0 && orderTotal < s.codMinOrder) {
    codReason = `Cash on Delivery needs a minimum order of ${inr(s.codMinOrder)}.`;
  } else if (hasAmount && s.codMaxOrder > 0 && orderTotal > s.codMaxOrder) {
    codReason = `Cash on Delivery is not available above ${inr(s.codMaxOrder)}.`;
  } else if (pincode && (s.codBlockedPincodes ?? []).includes(String(pincode))) {
    codReason = `Cash on Delivery isn't available for pincode ${pincode}.`;
  }

  let onlineReason = null;
  if (mode === "cod_only") {
    onlineReason = s.onlineDisabledMessage;
  } else if (!s.razorpayEnabled && !env.RAZORPAY_KEY_ID) {
    // Offering a method that cannot complete is worse than hiding it — the
    // customer would reach the gateway and hit an opaque failure.
    onlineReason = s.onlineDisabledMessage;
  }

  const codAvailable = !codReason;
  const onlineAvailable = !onlineReason;

  return {
    mode,
    codAvailable,
    onlineAvailable,
    codUnavailableReason: codReason,
    onlineUnavailableReason: onlineReason,
    codMinOrder: s.codMinOrder ?? 0,
    codMaxOrder: s.codMaxOrder ?? 0,
    methods: [
      {
        id: "online",
        label: "Online Payment",
        enabled: onlineAvailable,
        reason: onlineReason,
        providers: ["upi", "cards", "netbanking", "wallets"],
      },
      {
        id: "cod",
        label: "Cash on Delivery",
        enabled: codAvailable,
        reason: codReason,
      },
    ],
  };
};

/**
 * Shape served to the mobile app by GET /v1/config. Deliberately flat and
 * amount-free — the app uses it to decide what to render before a cart total
 * exists, then re-checks against /checkout/quote once there is one.
 */
export const publicPaymentConfig = async () => {
  const p = await resolvePaymentPolicy();
  return {
    mode: p.mode,
    codEnabled: p.codAvailable,
    onlineEnabled: p.onlineAvailable,
    codMinOrder: p.codMinOrder,
    codMaxOrder: p.codMaxOrder,
    codDisabledMessage: p.codUnavailableReason,
    onlineDisabledMessage: p.onlineUnavailableReason,
  };
};
