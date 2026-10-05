import rateLimit from "express-rate-limit";
import RedisStore from "rate-limit-redis";
import { getRedis } from "../config/redis.js";
import ApiError from "../utils/ApiError.js";
import { peekStoreSettings } from "../modules/admin/settings/storeSettings.js";
import { isReviewerEmail } from "../services/reviewerAccount.service.js";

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
export const buildLimiter = ({ windowMs, limit, keyGenerator, name, skipSuccessfulRequests = false, skip }) =>
  rateLimit({
    windowMs,
    limit,
    standardHeaders: "draft-7",
    legacyHeaders: false,
    keyGenerator: keyGenerator ?? ((req) => req.user?.id ?? req.ip),
    handler,
    store: buildStore(),
    skipFailedRequests: false,
    skipSuccessfulRequests,
    ...(skip && { skip }),
    requestPropertyName: `rateLimit:${name ?? "default"}`,
  });

// The Play reviewer address is public, so anyone could burn its budget and lock
// the reviewer out mid-review. Its code is fixed anyway; there is nothing to guard.
const skipReviewer = (req) => isReviewerEmail(req.body?.email);

// Per-endpoint presets (mirrors BACKEND_API.md §20)
// Email OTP issuing: 5 per address per 15 minutes. Higher than the old SMS cap
// of 3 because sending costs nothing here, but still low enough that the
// endpoint can't be used to mail-bomb a third party's inbox.
// Keyed on sessionId for resend, which has no `email` in its body.
export const emailOtpRequestLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 5,
  keyGenerator: (req) => `otp-req:${req.body?.email ?? req.body?.sessionId ?? req.ip}`,
  name: "otp-request",
  skip: skipReviewer,
});

// Verify request-level cap. The real brute-force defence is the 5-attempt
// lockout on the EmailOtp document; this only blocks IP-level spam.
export const emailOtpVerifyLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  keyGenerator: (req) => `otp-verify:${req.body?.email ?? req.ip}`,
  name: "otp-verify",
  skip: skipReviewer,
});

// Password guessing: 8 failed attempts per address per 15 minutes. Keyed on
// the email, not the IP, so rotating IPs doesn't buy extra guesses against one
// account; successful sign-ins don't count toward the cap.
export const passwordLoginLimiter = buildLimiter({
  windowMs: 15 * 60 * 1000,
  limit: 8,
  keyGenerator: (req) => `pw-login:${String(req.body?.email ?? req.ip).trim().toLowerCase()}`,
  name: "password-login",
  skipSuccessfulRequests: true,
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

// Settings → Advanced → "API rate limit". Read from the settings cache on each
// request (no DB round-trip); the default mirrors the old fixed value.
export const defaultUserLimiter = buildLimiter({
  windowMs: 60 * 1000,
  limit: () => Number(peekStoreSettings().advanced?.apiRateLimit) || 240,
  name: "default",
});
