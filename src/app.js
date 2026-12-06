import express from "express";
import path from "node:path";
import { fileURLToPath } from "node:url";
import helmet from "helmet";
import cors from "cors";
import compression from "compression";
import hpp from "hpp";
import pinoHttp from "pino-http";

import env, { corsOrigins, isProd } from "./config/env.js";
import logger from "./config/logger.js";
import requestId from "./middlewares/requestId.middleware.js";
import clientHeaders from "./middlewares/clientHeaders.middleware.js";
import notFound from "./middlewares/notFound.middleware.js";
import errorHandler from "./middlewares/error.middleware.js";
import { defaultUserLimiter } from "./middlewares/rateLimit.middleware.js";
import apiRoutes from "./routes/index.js";
import { deepHealthHandler } from "./routes/health.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const app = express();

// behind a TLS-terminating proxy in prod
app.set("trust proxy", 1);
app.disable("x-powered-by");

// security baseline
app.use(helmet({ crossOriginResourcePolicy: { policy: "cross-origin" } }));
app.use(
  cors({
    origin(origin, cb) {
      // Mobile clients send no Origin header; allow when undefined.
      if (!origin) return cb(null, true);
      if (corsOrigins.length === 0 || corsOrigins.includes(origin)) return cb(null, true);
      return cb(new Error(`CORS: origin '${origin}' not allowed`));
    },
    credentials: true,
    maxAge: 86400,
  }),
);

// observability
app.use(requestId);
app.use(
  pinoHttp({
    logger,
    customProps: (req) => ({ reqId: req.id, userId: req.user?.id }),
    customLogLevel: (_req, res, err) => {
      if (err || res.statusCode >= 500) return "error";
      if (res.statusCode >= 400) return "warn";
      return "info";
    },
  }),
);

// body parsers — webhooks need the raw body for signature checks, so stash it via `verify`.
app.use(
  express.json({
    limit: "1mb",
    verify: (req, _res, buf) => {
      if (req.originalUrl.startsWith(`${env.API_PREFIX}/webhooks/`)) {
        req.rawBody = buf;
      }
    },
  }),
);
app.use(express.urlencoded({ extended: true, limit: "1mb" }));

// hardening
app.use(hpp());
app.use(compression());

// client metadata + global rate limit (per-user fallback)
app.use(clientHeaders);

// health
app.get("/health", (_req, res) => res.json({ status: "ok", env: env.NODE_ENV, uptime: process.uptime() }));
// Pings MongoDB too; hit every 10 min by .github/workflows/keep-alive.yml so
// neither the Render instance nor the database connection goes cold.
app.get("/health/deep", deepHealthHandler());
app.get("/", (_req, res) => res.json({ name: "Carnet API", version: "1.0.0" }));

// versioned API
// Public assets referenced from emails. Mail clients block data: URIs and
// inline SVG, so the logo has to be a real file at an absolute https URL.
// Long cache: the file is content-stable and fetched by every mail client.
app.use(
  "/static",
  express.static(path.join(__dirname, "public"), {
    maxAge: "30d",
    immutable: true,
    fallthrough: true,
  }),
);

app.use(env.API_PREFIX, defaultUserLimiter, apiRoutes);

// 404 + error
app.use(notFound);
app.use(errorHandler);

export default app;
