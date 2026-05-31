import logger from "../config/logger.js";
import env from "../config/env.js";

/**
 * Shiprocket integration:
 *   1. POST /v1/external/auth/login          → token (cached ~1h)
 *   2. POST /v1/external/orders/create/adhoc → shipment_id / awb_code
 *   3. GET  /v1/external/courier/track/awb/:awb → tracking
 *
 * When SHIPROCKET_EMAIL / SHIPROCKET_PASSWORD are not configured the real call
 * is skipped (a warning is logged) so local/dev servers keep working.
 */
const SHIPROCKET_BASE = "https://apiv2.shiprocket.in/v1/external";
const PICKUP_LOCATION = process.env.SHIPROCKET_PICKUP_LOCATION || "Primary";

let cachedToken = null;
let cachedAt = 0;

const authed = async () => {
  if (!env.SHIPROCKET_EMAIL || !env.SHIPROCKET_PASSWORD) return null;
  if (cachedToken && Date.now() - cachedAt < 60 * 60 * 1000) return cachedToken;
  try {
    const res = await fetch(`${SHIPROCKET_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: env.SHIPROCKET_EMAIL, password: env.SHIPROCKET_PASSWORD }),
      signal: AbortSignal.timeout(8000),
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

const splitName = (full) => {
  const parts = String(full ?? "").trim().split(/\s+/).filter(Boolean);
  const first = parts.shift() ?? "Customer";
  // Shiprocket requires a (non-empty) last name field.
  return { first, last: parts.join(" ") || "." };
};

// Shiprocket wants "YYYY-MM-DD HH:mm".
const formatOrderDate = (d) => {
  const dt = d instanceof Date ? d : new Date(d ?? Date.now());
  const pad = (n) => String(n).padStart(2, "0");
  return `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}`;
};

const buildAdhocPayload = (order) => {
  const addr = order.address ?? {};
  const { first, last } = splitName(addr.name);
  const isCod = order.payment?.method === "cod";

  const items = (order.items ?? []).map((it) => ({
    name: it.name,
    sku: it.sku || it.variantId || it.productId,
    units: it.qty,
    selling_price: it.unitPrice,
  }));

  // Sensible parcel defaults (kg / cm); real values would come from product dims.
  return {
    order_id: order.orderNumber ?? String(order._id),
    order_date: formatOrderDate(order.placedAt),
    pickup_location: PICKUP_LOCATION,

    billing_customer_name: first,
    billing_last_name: last,
    billing_address: [addr.line1, addr.line2].filter(Boolean).join(", ") || addr.line1 || "N/A",
    billing_city: addr.city,
    billing_pincode: addr.pincode,
    billing_state: addr.state,
    billing_country: addr.country || "India",
    billing_email: order.email || "orders@carnet.app",
    billing_phone: addr.phone,

    shipping_is_billing: true,

    order_items: items,
    payment_method: isCod ? "COD" : "Prepaid",
    sub_total: order.subtotal ?? order.total,

    length: 10,
    breadth: 10,
    height: 5,
    weight: 0.5,
  };
};

/**
 * Create a real Shiprocket shipment for an order.
 * Returns `{ awb, courier, shipmentId }`. `awb` may be null until a courier is
 * assigned (Shiprocket assigns the AWB asynchronously after order creation).
 * Throws when configured but the API rejects the request, so the caller can
 * react. When credentials are absent it returns nulls (no shipment created).
 */
export const createShipment = async (order) => {
  if (!env.SHIPROCKET_EMAIL || !env.SHIPROCKET_PASSWORD) {
    logger.warn(
      { orderId: order?._id },
      "Shiprocket credentials not set — skipping real shipment creation.",
    );
    return { awb: null, courier: null, shipmentId: null, skipped: true };
  }

  const token = await authed();
  if (!token) {
    throw new Error("Shiprocket authentication failed");
  }

  const payload = buildAdhocPayload(order);
  const res = await fetch(`${SHIPROCKET_BASE}/orders/create/adhoc`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(15000),
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    logger.error(
      { status: res.status, response: data, orderId: order?._id },
      "Shiprocket order creation failed",
    );
    throw new Error(data?.message || `Shiprocket order creation failed (HTTP ${res.status})`);
  }

  logger.info(
    { orderId: order?._id, shipmentId: data.shipment_id, awb: data.awb_code },
    "Shiprocket shipment created",
  );

  return {
    awb: data.awb_code ?? null,
    courier: data.courier_name ?? "Shiprocket",
    shipmentId: data.shipment_id ?? null,
  };
};

export const track = async (awb) => {
  if (!awb) return null;
  const token = await authed();
  if (!token) return null;
  try {
    const res = await fetch(`${SHIPROCKET_BASE}/courier/track/awb/${awb}`, {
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
