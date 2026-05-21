import { Buffer } from "node:buffer";

/**
 * Opaque cursor utilities. We base64url-encode a small JSON blob so clients
 * can't trivially mutate it but we don't need server-side state.
 */
export const encodeCursor = (obj) =>
  Buffer.from(JSON.stringify(obj), "utf8").toString("base64url");

export const decodeCursor = (cursor) => {
  if (!cursor) return null;
  try {
    return JSON.parse(Buffer.from(cursor, "base64url").toString("utf8"));
  } catch {
    return null;
  }
};

export const clampLimit = (raw, { def = 20, max = 50 } = {}) => {
  const n = Number.parseInt(raw, 10);
  if (!Number.isFinite(n) || n <= 0) return def;
  return Math.min(n, max);
};

/**
 * Build a cursor page from an array of documents. The cursor is the `_id` of
 * the last item, optionally with a secondary sort field for stable ordering.
 */
export const buildCursorPage = (docs, limit, { secondaryField } = {}) => {
  const hasMore = docs.length > limit;
  const slice = hasMore ? docs.slice(0, limit) : docs;
  const last = slice[slice.length - 1];
  const cursor =
    hasMore && last
      ? encodeCursor(
          secondaryField
            ? { _id: last._id, [secondaryField]: last[secondaryField] }
            : { _id: last._id },
        )
      : null;
  return { data: slice, page: { cursor, hasMore, limit } };
};
