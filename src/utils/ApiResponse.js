/**
 * Centralised response helpers. Every success response funnels through here so
 * the envelope shape stays consistent across modules.
 *
 * - ok(res, data)            → 200 with `data`
 * - created(res, data)       → 201
 * - noContent(res)           → 204
 * - paginated(res, data, page) → 200 with `{ data, page }` envelope
 * - raw(res, status, body)   → escape hatch for non-standard payloads
 */
export const ok = (res, data, status = 200) => res.status(status).json(data);

export const created = (res, data) => res.status(201).json(data);

export const noContent = (res) => res.status(204).end();

export const paginated = (res, data, page, extra = {}) =>
  res.status(200).json({ data, page, ...extra });

export const raw = (res, status, body) => res.status(status).json(body);
