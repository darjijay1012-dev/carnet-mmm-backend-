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

/** Delivery charge for a cart subtotal, from Shipping settings. */
export const deliveryFor = async (subtotal) => {
  const { shipping } = await getStoreSettings();
  if (subtotal <= 0) return 0;
  const threshold = Number(shipping.freeShippingThreshold ?? 0);
  if (threshold === 0 || subtotal >= threshold) return 0;
  return Number(shipping.deliveryFee ?? 0);
};

export default { getStoreSettings, peekStoreSettings, invalidate, deliveryFor, mergeSettings, pickKnown };
