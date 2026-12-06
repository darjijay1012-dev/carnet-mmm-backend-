import logger from "../config/logger.js";
import env from "../config/env.js";
import { open } from "../utils/secretBox.js";
import { getStoreSettings } from "../modules/admin/settings/storeSettings.js";

/**
 * Shiprocket API client (https://apidocs.shiprocket.in).
 *
 *   POST /auth/login                      → bearer token (valid 10 days; cached 1h)
 *   GET  /settings/company/pickup         → pickup locations on the account
 *   POST /orders/create/adhoc             → order_id + shipment_id
 *   POST /orders/create/return            → reverse pickup (customer → warehouse)
 *   POST /courier/assign/awb              → AWB + courier (auto-selected; is_return for reverse)
 *   POST /courier/generate/pickup         → pickup scheduled
 *   POST /courier/generate/label          → label PDF URL
 *   POST /orders/cancel                   → cancel on Shiprocket
 *   GET  /courier/track/awb/:awb          → tracking
 *
 * Credentials come from Settings → Shipping (entered in the admin panel,
 * password encrypted at rest), falling back to SHIPROCKET_EMAIL /
 * SHIPROCKET_PASSWORD in the environment. Without either, every call is a
 * no-op that says so, so local servers keep working.
 */
const SHIPROCKET_BASE = "https://apiv2.shiprocket.in/v1/external";

/** Credentials in effect, and where they came from. */
export const getCredentials = async () => {
  const { shipping } = await getStoreSettings();
  const password = open(shipping.shiprocketPasswordSealed);
  if (shipping.shiprocketEmail && password) {
    return { email: shipping.shiprocketEmail, password, source: "settings" };
  }
  if (shipping.shiprocketEmail && shipping.shiprocketPasswordSealed && !password) {
    logger.warn("Stored Shiprocket password could not be decrypted (JWT_SECRET changed?); re-enter it in Settings");
  }
  if (env.SHIPROCKET_EMAIL && env.SHIPROCKET_PASSWORD) {
    return { email: env.SHIPROCKET_EMAIL, password: env.SHIPROCKET_PASSWORD, source: "env" };
  }
  return null;
};

export const isShiprocketConfigured = async () => Boolean(await getCredentials());

let tokenCache = { email: null, token: null, at: 0 };
export const resetTokenCache = () => {
  tokenCache = { email: null, token: null, at: 0 };
};

const login = async (creds) => {
  const res = await fetch(`${SHIPROCKET_BASE}/auth/login`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ email: creds.email, password: creds.password }),
    signal: AbortSignal.timeout(10000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.token) {
    const err = new Error(data?.message || `Shiprocket login failed (HTTP ${res.status})`);
    err.status = res.status;
    throw err;
  }
  return data.token;
};

const token = async () => {
  const creds = await getCredentials();
  if (!creds) return null;
  if (tokenCache.token && tokenCache.email === creds.email && Date.now() - tokenCache.at < 60 * 60 * 1000) {
    return tokenCache.token;
  }
  const t = await login(creds);
  tokenCache = { email: creds.email, token: t, at: Date.now() };
  return t;
};

/** Authenticated call. Throws with Shiprocket's own message on failure. */
const api = async (method, path, body, { timeout = 15000 } = {}) => {
  const t = await token();
  if (!t) {
    const err = new Error("Shiprocket is not connected. Add your Shiprocket login in Settings → Shipping.");
    err.code = "SHIPROCKET_NOT_CONFIGURED";
    throw err;
  }
  const res = await fetch(`${SHIPROCKET_BASE}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${t}` },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(timeout),
  });
  const data = await res.json().catch(() => ({}));
  if (res.status === 401) resetTokenCache();
  if (!res.ok) {
    const detail =
      data?.message ||
      (data?.errors ? Object.values(data.errors).flat().join("; ") : null) ||
      `HTTP ${res.status}`;
    const err = new Error(`Shiprocket: ${detail}`);
    err.status = res.status;
    err.response = data;
    throw err;
  }
  return data;
};

/** Log in with the configured credentials; the admin "Test" button. */
export const testConnection = async (override = null) => {
  const creds = override ?? (await getCredentials());
  if (!creds) {
    return { ok: false, error: "Shiprocket is not connected. Enter your Shiprocket login email and password." };
  }
  try {
    resetTokenCache();
    await login(creds);
    return { ok: true, message: `Shiprocket login succeeded as ${creds.email}` };
  } catch (err) {
    return { ok: false, error: err.message || "Shiprocket rejected the credentials or is unreachable" };
  }
};

/**
 * One pickup address as Shiprocket stores it: the named one, else the primary,
 * else the first. A reverse pickup is delivered back to this address.
 */
export const getPickupLocationRow = async (name) => {
  const data = await api("GET", "/settings/company/pickup");
  const rows = data?.data?.shipping_address ?? [];
  return (
    (name && rows.find((r) => r.pickup_location === name)) ||
    rows.find((r) => r.is_primary_location) ||
    rows[0] ||
    null
  );
};

/** Pickup addresses configured on the Shiprocket account. */
export const listPickupLocations = async () => {
  const data = await api("GET", "/settings/company/pickup");
  const rows = data?.data?.shipping_address ?? [];
  return rows.map((r) => ({
    name: r.pickup_location,
    address: [r.address, r.address_2, r.city, r.state, r.pin_code].filter(Boolean).join(", "),
    phone: r.phone ?? null,
    primary: Boolean(r.is_primary_location),
  }));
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

/** Shiprocket expects a 10-digit Indian mobile without +91. */
const localPhone = (p) => String(p ?? "").replace(/\D/g, "").slice(-10);

const buildAdhocPayload = (order, shipping, customerEmail) => {
  const addr = order.address ?? {};
  const { first, last } = splitName(addr.name);
  const isCod = order.payment?.method === "cod";
  const weights = order.deliveryBreakdown;
  const parcelWeight = order.orderType === "bulk" ? weights?.billableWeightKg : weights?.weightKg;

  return {
    order_id: order.orderNumber ?? String(order._id),
    order_date: formatOrderDate(order.placedAt),
    pickup_location: shipping.pickupLocation || process.env.SHIPROCKET_PICKUP_LOCATION || "Primary",

    billing_customer_name: first,
    billing_last_name: last,
    billing_address: [addr.line1, addr.line2].filter(Boolean).join(", ") || "N/A",
    billing_address_2: addr.landmark ?? "",
    billing_city: addr.city,
    billing_pincode: addr.pincode,
    billing_state: addr.state,
    billing_country: "India",
    billing_email: customerEmail || "orders@carnetmmm.com",
    billing_phone: localPhone(addr.phone),
    shipping_is_billing: true,

    order_items: (order.items ?? []).map((it) => ({
      name: it.name,
      sku: it.sku || it.variantId || it.productId,
      units: it.qty,
      selling_price: it.unitPrice,
      ...(it.hsnCode ? { hsn: it.hsnCode } : {}),
    })),
    payment_method: isCod ? "COD" : "Prepaid",
    shipping_charges: order.delivery ?? 0,
    total_discount: order.discount ?? 0,
    sub_total: order.total,

    length: shipping.parcelLengthCm,
    breadth: shipping.parcelBreadthCm,
    height: shipping.parcelHeightCm,
    // The order's own weight (product weights × qty); the default parcel for
    // orders placed before weights were recorded.
    weight: parcelWeight > 0 ? parcelWeight : shipping.parcelWeightKg,
  };
};

/**
 * Book a reverse pickup: the courier collects `items` from the customer's
 * address and delivers them to the store's pickup location.
 *
 * @param {object} order   The original order (plain object).
 * @param {object} ret     The return (plain object; `_id` makes the Shiprocket order id unique).
 * @param {Array<{name, sku, units, selling_price, hsn}>} items  Lines being returned.
 * @param {number} weightKg
 */
export const createReturnShipment = async (order, ret, items, weightKg) => {
  const { shipping } = await getStoreSettings();
  const wh = await getPickupLocationRow(shipping.pickupLocation || process.env.SHIPROCKET_PICKUP_LOCATION || "");
  if (!wh) throw new Error("No pickup address on the Shiprocket account to send the return to");
  const addr = order.address ?? {};
  const cust = splitName(addr.name);
  const store = splitName(wh.name || "Carnet Store");
  const subTotal = items.reduce((a, it) => a + it.selling_price * it.units, 0);

  const data = await api("POST", "/orders/create/return", {
    order_id: `${order.orderNumber ?? order._id}-R${String(ret._id).slice(-4)}`,
    order_date: formatOrderDate(new Date()),
    pickup_customer_name: cust.first,
    pickup_last_name: cust.last,
    pickup_address: [addr.line1, addr.line2].filter(Boolean).join(", ") || "N/A",
    pickup_address_2: addr.landmark ?? "",
    pickup_city: addr.city,
    pickup_state: addr.state,
    pickup_country: "India",
    pickup_pincode: addr.pincode,
    pickup_email: ret.customerEmail || "orders@carnetmmm.com",
    pickup_phone: localPhone(addr.phone),
    pickup_isd_code: "91",
    shipping_customer_name: store.first,
    shipping_last_name: store.last,
    shipping_address: wh.address,
    shipping_address_2: wh.address_2 ?? "",
    shipping_city: wh.city,
    shipping_country: wh.country || "India",
    shipping_pincode: String(wh.pin_code ?? ""),
    shipping_state: wh.state,
    shipping_email: wh.email || "orders@carnetmmm.com",
    shipping_isd_code: "91",
    shipping_phone: localPhone(wh.phone),
    order_items: items,
    payment_method: "PREPAID",
    total_discount: 0,
    sub_total: Math.round(subTotal * 100) / 100,
    length: shipping.parcelLengthCm,
    breadth: shipping.parcelBreadthCm,
    height: shipping.parcelHeightCm,
    weight: weightKg > 0 ? weightKg : shipping.parcelWeightKg,
  });
  if (!data?.shipment_id) {
    throw new Error(`Shiprocket did not create the return${data?.message ? `: ${data.message}` : ""}`);
  }
  return {
    shiprocketOrderId: data.order_id ? String(data.order_id) : null,
    shipmentId: String(data.shipment_id),
  };
};

/**
 * Map a courier status on a RETURN shipment to a return status: `picked` once
 * the courier has the parcel, `item_received` once it is delivered back to the
 * store. Null for statuses that don't move the return (scheduled, out for
 * pickup, exceptions).
 */
export const mapReturnCourierStatus = (raw) => {
  const s = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!s) return null;
  if (s === "delivered" || s === "return_delivered" || s === "rto_delivered") return "item_received";
  if (
    [
      "picked_up",
      "shipped",
      "in_transit",
      "out_for_delivery",
      "reached_at_destination_hub",
      "reached_destination_hub",
      "return_in_transit",
      "return_picked_up",
    ].includes(s)
  ) {
    return "picked";
  }
  return null;
};

/**
 * Create the Shiprocket order + shipment. Returns
 * `{ shiprocketOrderId, shipmentId, awb, courier }` (AWB is usually null here —
 * it comes from assignAwb).
 */
export const createShipment = async (order, { customerEmail } = {}) => {
  const { shipping } = await getStoreSettings();
  const data = await api("POST", "/orders/create/adhoc", buildAdhocPayload(order, shipping, customerEmail));
  logger.info({ orderId: order?._id, shipmentId: data.shipment_id, srOrderId: data.order_id }, "Shiprocket shipment created");
  return {
    shiprocketOrderId: data.order_id ? String(data.order_id) : null,
    shipmentId: data.shipment_id ? String(data.shipment_id) : null,
    awb: data.awb_code || null,
    courier: data.courier_name || null,
  };
};

/** Let Shiprocket pick the recommended courier and issue the AWB. */
export const assignAwb = async (shipmentId, { isReturn = false } = {}) => {
  const data = await api("POST", "/courier/assign/awb", {
    shipment_id: shipmentId,
    ...(isReturn ? { is_return: 1 } : {}),
  });
  const d = data?.response?.data ?? {};
  if (!d.awb_code) {
    const why = data?.response?.data?.awb_assign_error || data?.message || "no courier available for this pincode";
    throw new Error(`Shiprocket could not assign a courier: ${why}`);
  }
  return { awb: String(d.awb_code), courier: d.courier_name || "Shiprocket" };
};

export const schedulePickup = async (shipmentId) => {
  const data = await api("POST", "/courier/generate/pickup", { shipment_id: [shipmentId] });
  const d = data?.response ?? {};
  return { scheduledFor: d.pickup_scheduled_date ?? null, token: d.pickup_token_number ?? null };
};

export const generateLabel = async (shipmentId) => {
  const data = await api("POST", "/courier/generate/label", { shipment_id: [shipmentId] });
  if (!data?.label_url) throw new Error(`Shiprocket did not return a label${data?.response ? `: ${data.response}` : ""}`);
  return { labelUrl: data.label_url };
};

export const cancelShiprocketOrder = async (shiprocketOrderId) => {
  await api("POST", "/orders/cancel", { ids: [Number(shiprocketOrderId)] });
  return { cancelled: true };
};

/** Raw tracking payload for an AWB, or null when unavailable. */
export const track = async (awb) => {
  if (!awb) return null;
  try {
    return await api("GET", `/courier/track/awb/${encodeURIComponent(awb)}`, null, { timeout: 8000 });
  } catch (err) {
    logger.warn({ err: err.message, awb }, "Shiprocket track failed");
    return null;
  }
};

/**
 * Map a Shiprocket status (webhook `current_status` or tracking
 * `shipment_track[0].current_status`) to an order status, or null when the
 * status doesn't move the order. Normalised so "OUT FOR DELIVERY",
 * "out-for-delivery" and "Out_For_Delivery" all match.
 */
export const mapShiprocketStatus = (raw) => {
  const s = String(raw ?? "").trim().toLowerCase().replace(/[\s-]+/g, "_");
  if (!s) return null;
  if (s === "delivered") return "delivered";
  if (s === "out_for_delivery") return "out_for_delivery";
  if (["shipped", "in_transit", "picked_up", "reached_at_destination_hub", "in_transit_overseas", "reached_destination_hub", "misrouted"].includes(s)) {
    return "dispatched";
  }
  if (s.startsWith("rto")) return "returned";
  return null;
};

export default {
  getCredentials,
  isShiprocketConfigured,
  testConnection,
  listPickupLocations,
  createShipment,
  createReturnShipment,
  getPickupLocationRow,
  mapReturnCourierStatus,
  assignAwb,
  schedulePickup,
  generateLabel,
  cancelShiprocketOrder,
  track,
  mapShiprocketStatus,
};
