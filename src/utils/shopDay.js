import ApiError from "./ApiError.js";

/**
 * Days as the shop lives them: Indian time, whatever clock the server runs on.
 * India has no daylight saving, so every day is exactly 24 hours.
 */
export const SHOP_TIMEZONE = "Asia/Kolkata";
export const DAY_MS = 86_400_000;
const OFFSET_MS = 5.5 * 3_600_000;

/** "2026-12-28": the same key as `$dateToString` with SHOP_TIMEZONE. */
export const shopDayKey = (date) => new Date(date.getTime() + OFFSET_MS).toISOString().slice(0, 10);

/** Midnight in the shop on the day `daysAgo` days before `now`. */
export const startOfShopDay = (daysAgo = 0, now = new Date()) =>
  new Date(Date.parse(`${shopDayKey(now)}T00:00:00.000Z`) - OFFSET_MS - daysAgo * DAY_MS);

/** Midnight in the shop on the first of the month of `now`. */
export const startOfShopMonth = (now = new Date()) =>
  new Date(Date.parse(`${shopDayKey(now).slice(0, 7)}-01T00:00:00.000Z`) - OFFSET_MS);

/** "28 Dec" */
export const shopDayLabel = (date) =>
  date.toLocaleDateString("en-IN", { day: "2-digit", month: "short", timeZone: SHOP_TIMEZONE });

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

/**
 * A from/to filter as a query condition. "2026-03-01" is that whole day in the
 * shop; a full timestamp is used as given. Null when neither is set.
 */
export const betweenDays = (from, to) => {
  const at = (value) => {
    const d = new Date(value);
    if (Number.isNaN(d.getTime())) throw ApiError.badRequest("VALIDATION_ERROR", `"${value}" isn't a valid date`);
    return DATE_ONLY.test(value) ? startOfShopDay(0, d) : d;
  };
  if (!from && !to) return null;
  return {
    ...(from ? { $gte: at(from) } : {}),
    ...(to ? (DATE_ONLY.test(to) ? { $lt: new Date(at(to).getTime() + DAY_MS) } : { $lte: at(to) }) : {}),
  };
};
