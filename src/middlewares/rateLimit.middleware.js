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
// send-otp: 3 sends per phone per 15 minutes (guest-first auth spec, Rule 5).
export const sendOtpLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 3,
  keyGenerator: (req) => `otp-send:${req.body?.phone ?? req.ip}`,
  name: "otp-send",
});

// verify-otp request-level cap (the per-phone 5-attempt lockout is enforced by
// OtpAttempt in the service layer; this limiter just blocks brute IP spam).
export const verifyOtpLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 20,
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

// Invoice generation renders a PDF and round-trips to object storage, so it is
// far more expensive than a normal read — cheap to abuse, worth capping. Keyed
// on the authenticated identity, so mount this after the auth guard.
export const invoiceLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: 20,
  keyGenerator: (req) => `invoice:${req.user?.id ?? req.admin?.id ?? req.ip}`,
  name: "invoice",
});

export const defaultUserLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: 240,
  name: "default",
});
