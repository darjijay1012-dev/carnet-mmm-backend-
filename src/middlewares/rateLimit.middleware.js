import rateLimit from "express-rate-limit";
import RedisStore from "rate-limit-redis";
import { getRedis } from "../config/redis.js";
import ApiError from "../utils/ApiError.js";

const handler = (_req, _res, next) =>
  next(ApiError.tooMany("RATE_LIMITED", "Too many requests, please slow down."));

const buildStore = () => {
  const redis = getRedis();
  if (!redis) return undefined;
  return new RedisStore({
    sendCommand: (...args) => redis.call(...args),
  });
};

/**
 * Build a rate limiter. Uses Redis when available, falls back to in-memory
 * (per-process) — fine for single-instance dev.
 */
export const buildLimiter = ({ windowMs, limit, keyGenerator, name }) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: keyGenerator ?? ((req) => req.user?.id ?? req.ip),
    handler,
    store: buildStore(),
    skipFailedRequests: false,
    skipSuccessfulRequests: false,
    requestPropertyName: `rateLimit:${name ?? "default"}`,
  });

// Per-endpoint presets (mirrors BACKEND_API.md §20)
export const sendOtpLimiter = buildLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  keyGenerator: (req) => `otp-send:${req.body?.phone ?? req.ip}`,
  name: "otp-send",
});

export const verifyOtpLimiter = buildLimiter({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  keyGenerator: (req) => `otp-verify:${req.body?.phone ?? req.ip}`,
  name: "otp-verify",
});

export const searchSuggestLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: 60,
  keyGenerator: (req) => `sugg:${req.ip}`,
  name: "search-suggest",
});

export const productsListLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: 120,
  name: "products",
});

export const defaultUserLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: 240,
  name: "default",
});
