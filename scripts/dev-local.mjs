/**
 * The API for local development: local database, local photo storage and a
 * stand-in for Razorpay. Nothing it does can reach production.
 *
 *   npm run seed:local   (once: admin login, catalogue, a book in 3 colours)
 *   npm run dev:local
 *
 * See scripts/local-env.mjs for the settings and the checks that keep it local.
 */
import { createHmac } from "node:crypto";
import fs from "node:fs/promises";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

if (process.env.LOCAL_FILES_PORT === undefined) {
  console.error("Start this with `npm run dev:local`.");
  process.exit(1);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "tmp", "local-uploads");
const standIn = process.env.RAZORPAY_KEY_ID === "rzp_test_local";

// ── Two copies can't share the ports; say so before anything starts ─────────
const inUse = (port) =>
  new Promise((resolve) => {
    const socket = net.connect({ port, host: "127.0.0.1" });
    socket.once("connect", () => resolve(true)).once("error", () => resolve(false));
  });
const ports = [Number(process.env.PORT), Number(process.env.LOCAL_FILES_PORT), ...(standIn ? [4002] : [])];
const taken = [];
for (const port of ports) if (await inUse(port)) taken.push(port);
if (taken.length) {
  // The other copy may still be starting, so give it a few seconds to answer.
  let ours = false;
  for (let i = 0; i < 10 && !ours; i += 1) {
    if (i) await new Promise((r) => setTimeout(r, 500));
    ours = await fetch(`http://127.0.0.1:${process.env.PORT}/health`)
      .then((r) => r.json())
      .then((h) => h.status === "ok")
      .catch(() => false);
  }
  console.error(
    ours
      ? `\nThe local backend is already running on http://localhost:${process.env.PORT}, so there is nothing to start.\n` +
          "Press Ctrl+C here to close this copy. To restart the backend, press Ctrl+C in the terminal it runs in first.\n"
      : `\nAnother program is using port ${taken.join(", ")}. Close it, then run this again.\n`,
  );
  process.exit(1);
}

// ── Photo storage: PUT / GET / DELETE files under tmp/local-uploads ─────────
const TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".pdf": "application/pdf" };
http
  .createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Methods", "GET, PUT, DELETE");
    res.setHeader("Access-Control-Allow-Headers", "*");
    if (req.method === "OPTIONS") return res.writeHead(204).end();
    const file = path.resolve(root, `.${decodeURIComponent(new URL(req.url, "http://localhost").pathname)}`);
    if (!file.startsWith(root + path.sep)) return res.writeHead(400).end();
    try {
      if (req.method === "PUT") {
        const chunks = [];
        for await (const c of req) chunks.push(c);
        await fs.mkdir(path.dirname(file), { recursive: true });
        await fs.writeFile(file, Buffer.concat(chunks));
        return res.writeHead(200).end();
      }
      if (req.method === "DELETE") {
        await fs.rm(file, { force: true });
        return res.writeHead(204).end();
      }
      const body = await fs.readFile(file);
      res.setHeader("Content-Type", TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream");
      return res.writeHead(200).end(body);
    } catch {
      return res.writeHead(404).end();
    }
  })
  .listen(Number(process.env.LOCAL_FILES_PORT), () =>
    console.log(`Local photo storage on http://localhost:${process.env.LOCAL_FILES_PORT} (${root})`),
  );

// ── Razorpay stand-in, unless .env.local names a real test pair ─────────────
if (standIn) {
  const { __setClientForTests } = await import("../src/services/razorpay.service.js");
  const orders = new Map();
  const payments = new Map();
  let seq = Date.now();
  const find = (map, id) => {
    if (!map.has(id)) throw Object.assign(new Error("not found"), { statusCode: 400 });
    return map.get(id);
  };
  __setClientForTests({
    orders: {
      all: async () => ({ items: [] }),
      create: async (o) => {
        const order = { ...o, id: `order_local${(seq += 1)}`, status: "created" };
        orders.set(order.id, order);
        return order;
      },
      fetchPayments: async (id) => ({ items: [...payments.values()].filter((p) => p.order_id === id) }),
    },
    payments: {
      fetch: async (id) => find(payments, id),
      capture: async (id) => find(payments, id),
      refund: async (id, { amount }) => ({ id: `rfnd_local${(seq += 1)}`, payment_id: id, amount, status: "processed" }),
      fetchRefund: async (id, refundId) => ({ id: refundId, status: "processed" }),
    },
  });

  // Stands in for the customer finishing the payment page:
  //   POST http://localhost:4002/pay/<razorpay order id>   → what the app is handed
  // `?late` records the payment without telling anyone, like a closed app.
  http
    .createServer((req, res) => {
      res.setHeader("Access-Control-Allow-Origin", "*");
      const id = /^\/pay\/([\w]+)/.exec(req.url ?? "")?.[1];
      if (req.method !== "POST" || !orders.has(id)) return res.writeHead(404).end();
      const { amount, currency } = orders.get(id);
      const payment = {
        id: `pay_local${(seq += 1)}`, order_id: id, amount, currency, status: "captured", method: "upi",
        created_at: Math.floor(Date.now() / 1000),
      };
      payments.set(payment.id, payment);
      res.setHeader("Content-Type", "application/json");
      return res.writeHead(200).end(
        JSON.stringify({
          razorpayOrderId: id,
          razorpayPaymentId: payment.id,
          razorpaySignature: createHmac("sha256", process.env.RAZORPAY_KEY_SECRET).update(`${id}|${payment.id}`).digest("hex"),
        }),
      );
    })
    .listen(4002, "127.0.0.1", () => console.log("Razorpay stand-in on http://localhost:4002 (no real payments)"));
}

console.log(`Local database: ${process.env.MONGO_URI}`);
await import("../src/server.js");
