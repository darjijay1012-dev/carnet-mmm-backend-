/**
 * Admin response helpers. The admin panel expects the envelope:
 *   { success: true, data, meta? }
 * with offset-based pagination meta `{ page, limit, total, totalPages }`,
 * matching API_SPEC.md §1.
 */
export const ok = (res, data, status = 200) => res.status(status).json({ success: true, data });

export const created = (res, data) => res.status(201).json({ success: true, data });

export const noContent = (res) => res.status(204).end();

export const paginated = (res, data, meta) =>
  res.status(200).json({ success: true, data, meta });

export const buildMeta = (page, limit, total) => ({
  page,
  limit,
  total,
  totalPages: Math.max(1, Math.ceil(total / Math.max(limit, 1))),
});

export const parsePagination = (q, { defLimit = 20, maxLimit = 100 } = {}) => {
  const page = Math.max(1, Number.parseInt(q.page, 10) || 1);
  const rawLimit = Number.parseInt(q.limit, 10) || defLimit;
  const limit = Math.min(Math.max(1, rawLimit), maxLimit);
  return { page, limit, skip: (page - 1) * limit };
};

export const parseSort = (sortStr, allowed = {}, fallback = { createdAt: -1 }) => {
  if (!sortStr) return fallback;
  const desc = sortStr.startsWith("-");
  const key = desc ? sortStr.slice(1) : sortStr;
  if (!allowed[key]) return fallback;
  return { [allowed[key]]: desc ? -1 : 1 };
};
