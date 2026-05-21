import logger from "../config/logger.js";
import env from "../config/env.js";

/**
 * Thin wrapper around Shiprocket. Real implementation would:
 *   1. POST /v1/external/auth/login → token
 *   2. POST /v1/external/orders/create/adhoc → AWB
 *   3. GET  /v1/external/courier/track/awb/:awb → tracking
 * For now we return deterministic stubs so the API contract is honoured.
 */
let cachedToken = null;
let cachedAt = 0;

const authed = async () => {
  if (!env.SHIPROCKET_EMAIL || !env.SHIPROCKET_PASSWORD) return null;
  if (cachedToken && Date.now() - cachedAt < 60 * 60 * 1000) return cachedToken;
  try {
    const res = await fetch("https://apiv2.shiprocket.in/v1/external/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: env.SHIPROCKET_EMAIL, password: env.SHIPROCKET_PASSWORD }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    const data = await res.json();
    cachedToken = data.token;
    cachedAt = Date.now();
    return cachedToken;
  } catch (err) {
    logger.warn({ err }, "Shiprocket auth failed");
    return null;
  }
};

export const createShipment = async (order) => {
  const token = await authed();
  if (!token) {
    return { awb: `SR${Date.now()}`, courier: "Shiprocket Surface" };
  }
  // Real call would POST /create/adhoc here.
  return { awb: `SR${Date.now()}`, courier: "Shiprocket Surface" };
};

export const track = async (awb) => {
  if (!awb) return null;
  const token = await authed();
  if (!token) return null;
  try {
    const res = await fetch(`https://apiv2.shiprocket.in/v1/external/courier/track/awb/${awb}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) return null;
    return res.json();
  } catch (err) {
    logger.warn({ err, awb }, "Shiprocket track failed");
    return null;
  }
};
