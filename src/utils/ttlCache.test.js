import { test } from "node:test";
import assert from "node:assert/strict";
import { ttlCache } from "./ttlCache.js";

test("caches within the TTL and shares one load across concurrent callers", async () => {
  let loads = 0;
  const get = ttlCache(60_000, async () => ({ n: ++loads }));
  const [a, b, c] = await Promise.all([get(), get(), get()]);
  assert.equal(loads, 1);
  assert.equal(a, b);
  assert.equal(b, c);
  assert.equal((await get()).n, 1);
});

test("invalidate() forces a fresh load", async () => {
  let loads = 0;
  const get = ttlCache(60_000, async () => ++loads);
  assert.equal(await get(), 1);
  get.invalidate();
  assert.equal(await get(), 2);
});

test("a load in flight during invalidate() is not stored", async () => {
  let release;
  let loads = 0;
  const get = ttlCache(60_000, () => {
    loads += 1;
    if (loads === 1) return new Promise((r) => (release = () => r("stale")));
    return Promise.resolve("fresh");
  });
  const first = get();
  await new Promise((r) => setImmediate(r)); // let the load start
  get.invalidate(); // admin write lands while the old read is still running
  release();
  assert.equal(await first, "stale"); // that caller still gets its answer…
  assert.equal(await get(), "fresh"); // …but the cache does not keep it
});

test("expires after the TTL", async () => {
  let loads = 0;
  const get = ttlCache(5, async () => ++loads);
  await get();
  await new Promise((r) => setTimeout(r, 15));
  assert.equal(await get(), 2);
});

test("a failed load is not cached", async () => {
  let loads = 0;
  const get = ttlCache(60_000, async () => {
    loads += 1;
    if (loads === 1) throw new Error("db blip");
    return "ok";
  });
  await assert.rejects(get(), /db blip/);
  assert.equal(await get(), "ok");
});
