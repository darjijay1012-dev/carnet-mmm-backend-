import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * GET /health/deep and the keep-alive workflow that calls it. The MongoDB
 * probe is injected, so nothing connects anywhere; the real .env is never
 * loaded.
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const backendRoot = path.resolve(here, "..", "..");
process.env.DOTENV_CONFIG_PATH = path.join(backendRoot, ".env.does-not-exist");
Object.assign(process.env, { NODE_ENV: "test", LOG_LEVEL: "silent", MONGO_URI: "mongodb://127.0.0.1:1/never-connected" });

const { default: express } = await import("express");
const { deepHealthHandler, pingMongo } = await import("./health.js");

let server;
let base;
before(async () => {
  const app = express();
  app.get("/ok", deepHealthHandler({ ping: async () => {} }));
  app.get("/down", deepHealthHandler({ ping: async () => { throw new Error("connection refused"); } }));
  app.get("/slow", deepHealthHandler({ ping: () => new Promise(() => {}), timeoutMs: 50 }));
  app.get("/real", deepHealthHandler());
  await new Promise((r) => { server = app.listen(0, "127.0.0.1", r); });
  base = `http://127.0.0.1:${server.address().port}`;
});
after(() => {
  server?.closeAllConnections();
  server?.close();
});

const get = async (p) => {
  const res = await fetch(`${base}${p}`);
  return { status: res.status, body: await res.json(), cache: res.headers.get("cache-control") };
};

test("healthy database → 200 ok with latency and uptime", async () => {
  const r = await get("/ok");
  assert.equal(r.status, 200);
  assert.equal(r.body.status, "ok");
  assert.equal(r.body.mongo.ok, true);
  assert.equal(typeof r.body.mongo.latencyMs, "number");
  assert.equal(typeof r.body.uptime, "number");
  assert.equal(r.cache, "no-store");
});

test("ping fails → 503 degraded, short error code, no internals leaked", async () => {
  const r = await get("/down");
  assert.equal(r.status, 503);
  assert.equal(r.body.status, "degraded");
  assert.deepEqual({ ok: r.body.mongo.ok, error: r.body.mongo.error }, { ok: false, error: "PING_FAILED" });
  assert.ok(!JSON.stringify(r.body).includes("connection refused"));
});

test("ping hangs → 503 with TIMEOUT instead of hanging the request", async () => {
  const r = await get("/slow");
  assert.equal(r.status, 503);
  assert.equal(r.body.mongo.error, "TIMEOUT");
});

test("not connected (the default probe) → 503 NOT_CONNECTED", async () => {
  await assert.rejects(pingMongo(), { code: "NOT_CONNECTED" });
  const r = await get("/real");
  assert.equal(r.status, 503);
  assert.equal(r.body.mongo.error, "NOT_CONNECTED");
});

test("app.js mounts /health/deep next to /health", () => {
  const appSrc = readFileSync(path.join(backendRoot, "src", "app.js"), "utf8");
  assert.ok(appSrc.includes('app.get("/health/deep", deepHealthHandler())'));
  assert.ok(appSrc.includes('app.get("/health",'));
});

test("keep-alive workflow pings /health/deep every 10 minutes and tolerates failures", () => {
  const yml = readFileSync(path.join(backendRoot, ".github", "workflows", "keep-alive.yml"), "utf8");
  assert.ok(yml.includes('cron: "*/10 * * * *"'));
  assert.ok(yml.includes("workflow_dispatch"));
  assert.ok(yml.includes("https://carnet-mmm-backend.onrender.com/health/deep"));
  assert.ok(yml.includes("continue-on-error: true"));
});
