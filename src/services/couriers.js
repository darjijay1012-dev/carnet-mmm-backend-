/**
 * Supported couriers and how to build a public tracking link for each.
 *
 * Shipping is handled manually: staff hand the parcel to a courier, then type
 * the courier and AWB into the order in the admin panel. There is no carrier
 * API here — Shree Maruti has no public self-serve API, and the Shiprocket
 * sync in admin/delivery is still a stub — so nothing updates these fields
 * automatically. What this file buys is that the *customer-facing* tracking
 * link matches the courier the parcel actually went out with, instead of
 * always pointing at Shiprocket.
 *
 * `track` receives the AWB and returns a public URL, or null when the carrier
 * has no linkable tracking page (the app then shows the AWB alone).
 *
 * Adding a courier: add an entry here. Nothing else needs to change — the
 * admin dropdown and the API validation both read from this list.
 */

export const COURIERS = {
  shree_maruti: {
    label: "Shree Maruti Courier",
    track: (awb) => `https://www.shreemaruti.com/tracking?docketNo=${encodeURIComponent(awb)}`,
  },
  shiprocket: {
    label: "Shiprocket",
    track: (awb) => `https://shiprocket.co/tracking/${encodeURIComponent(awb)}`,
  },
  delhivery: {
    label: "Delhivery",
    track: (awb) => `https://www.delhivery.com/track/package/${encodeURIComponent(awb)}`,
  },
  bluedart: {
    label: "Blue Dart",
    track: (awb) =>
      `https://www.bluedart.com/web/guest/trackdartresultthirdparty?trackFor=0&trackNo=${encodeURIComponent(awb)}`,
  },
  dtdc: {
    label: "DTDC",
    track: (awb) => `https://www.dtdc.in/tracking/shipment-tracking.asp?strCnno=${encodeURIComponent(awb)}`,
  },
  india_post: {
    label: "India Post",
    track: () => "https://www.indiapost.gov.in/_layouts/15/DOP.Portal.Tracking/TrackConsignment.aspx",
  },
  other: {
    label: "Other",
    track: () => null,
  },
};

export const COURIER_KEYS = Object.keys(COURIERS);

/** Human label for a stored courier key. Unknown keys echo back as-is. */
export const courierLabel = (key) => (key ? (COURIERS[key]?.label ?? key) : null);

/**
 * Public tracking URL for a shipment, or null.
 *
 * Returns null rather than guessing when the courier is unknown or unset: a
 * link that 404s is worse than no link, because the customer reads it as the
 * parcel having gone missing.
 */
export const trackingUrl = (courierKey, awb) => {
  if (!awb) return null;
  const entry = COURIERS[courierKey];
  if (!entry) return null;
  return entry.track(awb) ?? null;
};
