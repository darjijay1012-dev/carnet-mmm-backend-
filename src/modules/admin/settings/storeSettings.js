import logger from "../../../config/logger.js";
import Settings, { DEFAULT_SETTINGS } from "../models/settings.model.js";

/**
 * Cached read of the GLOBAL settings document, merged over the defaults.
 *
 * Read on hot paths (cart pricing, every API request's rate limit, every audit
 * write), so it is cached briefly and dropped by `invalidate()` on every admin
 * save — a change takes effect on the next request, not after the TTL.
 *
 * Only keys that exist in DEFAULT_SETTINGS are returned. Keys written by older
 * admin builds (`codEnabled`, `codLimit`, …) are still in some stored
 * documents; passing them through is what made the panel re-submit them and
 * fail validation.
 */

const TTL_MS = 30 * 1000;
let cache = { at: 0, value: null };
let inflight = null;

export const pickKnown = (section, obj = {}) => {
  const out = {};
  for (const k of Object.keys(DEFAULT_SETTINGS[section] ?? {})) {
    out[k] = obj?.[k] !== undefined ? obj[k] : DEFAULT_SETTINGS[section][k];
  }
  return out;
};

export const mergeSettings = (doc) => {
  const out = {};
  for (const section of Object.keys(DEFAULT_SETTINGS)) out[section] = pickKnown(section, doc?.[section]);
  return out;
};

export const invalidate = () => {
  cache = { at: 0, value: null };
};

export const getStoreSettings = async () => {
  if (cache.value && Date.now() - cache.at < TTL_MS) return cache.value;
  if (inflight) return inflight;
  inflight = Settings.findById("GLOBAL")
    .lean()
    .then((doc) => {
      cache = { at: Date.now(), value: mergeSettings(doc) };
      return cache.value;
    })
    .catch((err) => {
      // A settings read must never take the API down; fall back to the last
      // good value, then to the defaults.
      logger.error({ err }, "settings read failed; using cached/default settings");
      return cache.value ?? mergeSettings(null);
    })
    .finally(() => {
      inflight = null;
    });
  return inflight;
};

/**
 * Last known value without waiting on the database. For synchronous callers
 * (the rate limiter's `limit` function); kicks off a refresh when stale.
 */
export const peekStoreSettings = () => {
  if (!cache.value || Date.now() - cache.at >= TTL_MS) getStoreSettings().catch(() => {});
  return cache.value ?? mergeSettings(null);
};

const normState = (s) => String(s ?? "").trim().toLowerCase();

/** True when `state` is the store's registered state (Settings → Tax). */
export const isHomeState = (state, tax = DEFAULT_SETTINGS.tax) =>
  normState(state) !== "" && normState(state) === normState(tax?.homeState ?? DEFAULT_SETTINGS.tax.homeState);

/** Shipping weight of `qty` units of a product, falling back to the store default. */
export const lineWeightKg = (product, qty, shipping = DEFAULT_SETTINGS.shipping) => {
  const unit = Number(product?.weightKg);
  const perUnit = Number.isFinite(unit) && unit > 0 ? unit : Number(shipping.defaultProductWeightKg ?? 0);
  return perUnit * qty;
};

const round3 = (n) => Math.round(n * 1000) / 1000;

/**
 * Price delivery from Shipping settings. Pure — `deliveryFor` feeds it the
 * cached settings.
 *
 * `state` is the delivery address's state. When it is unknown (a cart with no
 * address yet) the in-state rate is used as the estimate; checkout re-prices
 * with the real address.
 */
export const priceDelivery = ({ shipping, tax }, { subtotal, weightKg = 0, state = null }) => {
  const inState = state == null || isHomeState(state, tax);
  const out = {
    delivery: 0,
    mode: shipping.chargeMode === "flat" ? "flat" : "weight",
    zone: inState ? "in_state" : "out_of_state",
    weightKg: round3(weightKg),
    chargeableWeightKg: 0,
    ratePerKg: null,
    freeDelivery: false,
  };
  if (subtotal <= 0) return out;

  const threshold = Number(shipping.freeShippingThreshold ?? 0);
  if (threshold > 0 && subtotal >= threshold) return { ...out, freeDelivery: true };

  if (out.mode === "flat") return { ...out, delivery: Number(shipping.deliveryFee ?? 0) };

  const slab = Number(shipping.weightSlabKg ?? 0);
  // Round the weight before dividing so 1.5 / 0.5 float noise can't add a slab.
  const w = round3(weightKg);
  const chargeable = slab > 0 ? round3(Math.max(1, Math.ceil(round3(w / slab))) * slab) : w;
  const rate = Number((inState ? shipping.ratePerKgInState : shipping.ratePerKgOutOfState) ?? 0);
  return { ...out, chargeableWeightKg: chargeable, ratePerKg: rate, delivery: Math.round(chargeable * rate) };
};

/** Delivery charge (and its breakdown) for a cart, from the current settings. */
export const deliveryFor = async (args) => priceDelivery(await getStoreSettings(), args);

export default {
  getStoreSettings,
  peekStoreSettings,
  invalidate,
  deliveryFor,
  priceDelivery,
  lineWeightKg,
  isHomeState,
  mergeSettings,
  pickKnown,
};
