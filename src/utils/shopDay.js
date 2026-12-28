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
