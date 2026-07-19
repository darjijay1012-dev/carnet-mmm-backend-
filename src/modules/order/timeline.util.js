const STATUS_LABELS = {
  pending_payment: "Pending Payment",
  placed: "Order Placed",
  confirmed: "Confirmed",
  packed: "Packed",
  dispatched: "Dispatched",
  out_for_delivery: "Out for Delivery",
  delivered: "Delivered",
  cancelled: "Cancelled",
  returned: "Returned",
};

// Canonical linear order of the happy-path steps rendered in the app timeline.
const TIMELINE_ORDER = [
  "placed",
  "confirmed",
  "packed",
  "dispatched",
  "out_for_delivery",
  "delivered",
];

/**
 * Advance an order's timeline to `code` in place.
 *
 * Updates the existing placeholder step matching `code` instead of pushing a
 * duplicate (which is what produced stale `upcoming` rows plus appended `done`
 * rows at the tail). Also back-fills any earlier happy-path steps that were
 * skipped so the timeline stays coherent, and appends terminal states
 * (cancelled/returned) that have no placeholder.
 *
 * @param {object} order   Mongoose order document (with a `timeline` array).
 * @param {string} code    Target status code, e.g. "confirmed".
 * @param {object} [opts]
 * @param {string} [opts.note]  Optional note appended to the target label.
 */
export const advanceTimeline = (order, code, { note } = {}) => {
  order.timeline = order.timeline ?? [];
  const now = new Date();
  const targetIndex = TIMELINE_ORDER.indexOf(code);

  // Terminal / off-path states (cancelled, returned) have no placeholder.
  if (targetIndex === -1) {
    const existing = order.timeline.find((t) => t.code === code);
    const label = note?.trim()
      ? `${STATUS_LABELS[code] ?? code}: ${note.trim()}`
      : STATUS_LABELS[code] ?? code;
    if (existing) {
      existing.at = now;
      existing.done = true;
      existing.upcoming = false;
      existing.active = true;
      existing.label = label;
    } else {
      order.timeline.push({ code, label, at: now, done: true, active: true, upcoming: false });
    }
    return;
  }

  // Happy path: mark this step and every earlier step done, clear later ones.
  for (const entry of order.timeline) {
    const idx = TIMELINE_ORDER.indexOf(entry.code);
    if (idx === -1) continue;
    if (idx < targetIndex) {
      entry.done = true;
      entry.upcoming = false;
      entry.active = false;
      entry.at = entry.at ?? now;
    } else if (idx === targetIndex) {
      entry.done = true;
      entry.upcoming = false;
      entry.active = true;
      entry.at = now;
      if (note?.trim()) entry.label = `${STATUS_LABELS[code] ?? entry.label}: ${note.trim()}`;
    } else {
      entry.done = false;
      entry.active = false;
      entry.upcoming = true;
    }
  }

  // Defensive: if the placeholder was somehow missing, insert it in order.
  if (!order.timeline.some((t) => t.code === code)) {
    order.timeline.push({
      code,
      label: STATUS_LABELS[code] ?? code,
      at: now,
      done: true,
      active: true,
      upcoming: false,
    });
  }
};

export { STATUS_LABELS, TIMELINE_ORDER };
