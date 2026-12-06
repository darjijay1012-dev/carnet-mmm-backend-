import logger from "../config/logger.js";

// Successful lookups never change (a pincode's district/state is fixed), so
// keep them in memory: the India Post API is slow and sometimes times out.
const cache = new Map();
const CACHE_MAX = 5000;

const fetchOnce = async (pincode, timeoutMs) => {
  const res = await fetch(`https://api.postalpincode.in/pincode/${pincode}`, {
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`India Post HTTP ${res.status}`);
  const data = await res.json();
  const entry = Array.isArray(data) ? data[0] : null;
  if (!entry || entry.Status !== "Success" || !entry.PostOffice?.length) return null;
  const first = entry.PostOffice[0];
  return {
    pincode,
    city: first.District ?? first.Name ?? null,
    state: first.State ?? null,
    country: first.Country ?? "IN",
  };
};

/**
 * India Post pincode lookup. Public, key-less API.
 *
 * Tells "no such pincode" apart from "couldn't check": `{ status: "found",
 * locality }`, `{ status: "not_found" }` or `{ status: "unavailable" }` (the API
 * timed out / failed twice). A slow API used to read as "Not serviceable".
 */
export const lookupPincodeDetailed = async (pincode) => {
  const hit = cache.get(pincode);
  if (hit) return { status: "found", locality: hit };
  for (const timeoutMs of [5000, 8000]) {
    try {
      const locality = await fetchOnce(pincode, timeoutMs);
      if (!locality) return { status: "not_found" };
      if (cache.size >= CACHE_MAX) cache.delete(cache.keys().next().value);
      cache.set(pincode, locality);
      return { status: "found", locality };
    } catch (err) {
      logger.warn({ err, pincode, timeoutMs }, "Pincode lookup failed");
    }
  }
  return { status: "unavailable" };
};

/** The locality for a pincode, or null if it doesn't exist or couldn't be checked. */
export const lookupPincode = async (pincode) => {
  const r = await lookupPincodeDetailed(pincode);
  return r.status === "found" ? r.locality : null;
};
