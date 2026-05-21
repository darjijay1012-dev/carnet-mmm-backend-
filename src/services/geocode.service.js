import env from "../config/env.js";
import logger from "../config/logger.js";

/**
 * Reverse-geocode coordinates → address parts. Proxies the Google Geocoding
 * API so the API key never leaves the server. Falls back to a stub in dev if
 * no key is configured.
 */
export const reverseGeocode = async ({ lat, lng }) => {
  if (!env.GOOGLE_GEOCODING_API_KEY) {
    return {
      line1: null,
      city: null,
      state: null,
      pincode: null,
      landmark: null,
      _stub: true,
    };
  }
  const url = new URL("https://maps.googleapis.com/maps/api/geocode/json");
  url.searchParams.set("latlng", `${lat},${lng}`);
  url.searchParams.set("key", env.GOOGLE_GEOCODING_API_KEY);
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) return null;
    const data = await res.json();
    const first = data.results?.[0];
    if (!first) return null;
    const get = (type) =>
      first.address_components.find((c) => c.types.includes(type))?.long_name ?? null;
    return {
      line1: get("route") || get("sublocality_level_1") || null,
      city: get("locality") || get("administrative_area_level_2"),
      state: get("administrative_area_level_1"),
      pincode: get("postal_code"),
      landmark: get("point_of_interest") || null,
    };
  } catch (err) {
    logger.warn({ err }, "Reverse geocode failed");
    return null;
  }
};
