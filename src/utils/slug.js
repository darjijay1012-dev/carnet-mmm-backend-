/**
 * URL slugs for catalogue records (categories, subcategories, products).
 *
 * The admin panel never asked the operator for a slug — the form only has a
 * name — but every create schema required one, so each "Add" failed with a bare
 * "Required". Slugs are now derived from the name on the server when the client
 * leaves them out, and made unique against whatever already exists.
 */

const MAX_LEN = 80;

/** "School Stationery & Art" → "school-stationery-and-art". */
export const slugify = (input) =>
  String(input ?? "")
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "") // strip accents: "Café" → "cafe"
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_LEN)
    .replace(/-+$/g, "");

/**
 * First free slug for `source`, trying "x", "x-2", "x-3"… `isTaken(slug)` says
 * whether a candidate is already used (may be async). A name with no Latin
 * letters or digits (e.g. Gujarati / Hindi) slugifies to "", so `fallback`
 * names the record type instead and a short random suffix keeps it unique.
 */
export const uniqueSlug = async (source, isTaken, { fallback = "item" } = {}) => {
  const base = slugify(source) || `${fallback}-${Math.random().toString(36).slice(2, 8)}`;
  if (!(await isTaken(base))) return base;
  for (let n = 2; n <= 50; n += 1) {
    const candidate = `${base.slice(0, MAX_LEN - String(n).length - 1)}-${n}`;
    // eslint-disable-next-line no-await-in-loop
    if (!(await isTaken(candidate))) return candidate;
  }
  return `${base.slice(0, MAX_LEN - 7)}-${Date.now().toString(36).slice(-6)}`;
};

/** Case-insensitive exact-match RegExp for a user-supplied name. */
export const exactNameRegex = (name) =>
  new RegExp(`^${String(name).trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`, "i");
