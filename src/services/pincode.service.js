import logger from "../config/logger.js";

/**
 * India Post pincode lookup. Public, key-less API.
 * Returns null if the pincode is not serviceable or the API is unreachable.
 */
export const lookupPincode = async (pincode) => {
  try {
    const res = await fetch(`https://api.postalpincode.in/pincode/${pincode}`, {
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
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
  } catch (err) {
    logger.warn({ err, pincode }, "Pincode lookup failed");
    return null;
  }
};
