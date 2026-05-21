import express from "express";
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
app.get("/", (_req, res) => res.json({ name: "Huseni Hub API", version: "1.0.0" }));

// versioned API
app.use(env.API_PREFIX, defaultUserLimiter, apiRoutes);

// 404 + error
app.use(notFound);
app.use(errorHandler);

export default app;
