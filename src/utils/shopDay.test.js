import assert from "node:assert/strict";
import { test } from "node:test";

import { shopDayKey, shopDayLabel, startOfShopDay, startOfShopMonth } from "./shopDay.js";

test("the shop's day starts at midnight in India, not at 5:30 in the morning", () => {
  // 00:10 on 28 December in India is still the 27th in UTC.
  const justAfterMidnight = new Date("2026-12-27T18:40:00Z");
  assert.equal(shopDayKey(justAfterMidnight), "2026-12-28");
  assert.equal(startOfShopDay(0, justAfterMidnight).toISOString(), "2026-12-27T18:30:00.000Z");
  assert.equal(startOfShopDay(0, new Date("2026-12-27T18:20:00Z")).toISOString(), "2026-12-26T18:30:00.000Z");
});

test("going back days crosses months and years, and every start is its own day", () => {
  const now = new Date("2027-01-02T09:00:00Z");
  const days = [0, 1, 2, 3].map((n) => shopDayKey(startOfShopDay(n, now)));
  assert.deepEqual(days, ["2027-01-02", "2027-01-01", "2026-12-31", "2026-12-30"]);
  assert.equal(startOfShopMonth(now).toISOString(), "2026-12-31T18:30:00.000Z");
  assert.equal(shopDayLabel(startOfShopDay(2, now)), "31 Dec");
});
