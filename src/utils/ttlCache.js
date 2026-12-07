/**
 * In-process cache for one public, rarely-changing read (category list, home
 * banners) that every app launch fetches.
 *
 *   const getThing = ttlCache(60_000, loadThing);
 *   await getThing();        // cached for 60 s
 *   getThing.invalidate();   // drop it now (after an admin write)
 *
 * Concurrent misses share one load, so a burst of app opens after a deploy or
 * an expiry costs one database read, not one per request. A load that started
 * before invalidate() is never stored, so an admin save cannot be overwritten
 * by the stale read that was already in flight.
 *
 * Per process: with several replicas, an admin change is visible at once on
 * the instance that handled it and within `ttlMs` on the others.
 */
export const ttlCache = (ttlMs, load) => {
  let value;
  let at = 0;
  let pending = null;
  let generation = 0;

  const get = () => {
    if (at && Date.now() - at < ttlMs) return Promise.resolve(value);
    if (pending) return pending;
    const gen = generation;
    pending = Promise.resolve()
      .then(load)
      .then((v) => {
        if (gen === generation) {
          value = v;
          at = Date.now();
        }
        return v;
      })
      .finally(() => {
        if (gen === generation) pending = null;
      });
    return pending;
  };

  get.invalidate = () => {
    generation += 1;
    value = undefined;
    at = 0;
    pending = null;
  };
  return get;
};

export default ttlCache;
