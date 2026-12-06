import mongoose from "mongoose";
import logger from "../config/logger.js";

/**
 * GET /health/deep — liveness that also proves the database answers.
 *
 * `/health` only says the process is up. This one runs a MongoDB `ping`, so
 * the keep-alive workflow (.github/workflows/keep-alive.yml) that calls it
 * every 10 minutes keeps both the Render instance and the Atlas connection
 * warm, and an uptime monitor can tell "API up, database down" apart.
 *
 *   200 { status: "ok",       mongo: { ok: true,  latencyMs }, uptime }
 *   503 { status: "degraded", mongo: { ok: false, latencyMs, error }, uptime }
 *
 * No auth and nothing sensitive in the body: the error is a short code, never
 * a connection string.
 */

const PING_TIMEOUT_MS = 3000;

/** Default probe: an admin `ping` on the live Mongoose connection. */
export const pingMongo = async () => {
  const conn = mongoose.connection;
  if (conn.readyState !== 1 || !conn.db) throw Object.assign(new Error("not connected"), { code: "NOT_CONNECTED" });
  await conn.db.admin().ping();
};

const withTimeout = (promise, ms) =>
  Promise.race([
    promise,
    new Promise((_, reject) => {
      const t = setTimeout(() => reject(Object.assign(new Error("ping timed out"), { code: "TIMEOUT" })), ms);
      t.unref?.();
    }),
  ]);

/** Handler factory, so tests can inject a fake probe. */
export const deepHealthHandler =
  ({ ping = pingMongo, timeoutMs = PING_TIMEOUT_MS } = {}) =>
  async (_req, res) => {
    const started = process.hrtime.bigint();
    let ok = true;
    let error;
    try {
      await withTimeout(Promise.resolve().then(ping), timeoutMs);
    } catch (err) {
      ok = false;
      error = err?.code === "TIMEOUT" || err?.code === "NOT_CONNECTED" ? err.code : "PING_FAILED";
      logger.warn({ err: err?.message, code: error }, "deep health check: MongoDB ping failed");
    }
    const latencyMs = Math.round(Number(process.hrtime.bigint() - started) / 1e5) / 10;
    res.set("Cache-Control", "no-store");
    return res.status(ok ? 200 : 503).json({
      status: ok ? "ok" : "degraded",
      mongo: { ok, latencyMs, ...(error ? { error } : {}) },
      uptime: process.uptime(),
    });
  };

export default deepHealthHandler;
