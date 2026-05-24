# Huseni Hub — Backend API

Node.js + Express 5 + MongoDB (Mongoose 8) implementation of `BACKEND_API.md`.

## Stack (2026, all current major versions, no deprecated libs)

| Concern | Library |
|---|---|
| Runtime | Node.js 20 LTS / 22+ (ESM) |
| HTTP | Express 5 |
| ODM | Mongoose 8 |
| Validation | Zod 3 |
| JWT | jose 5 (RS256 or HS256 fallback) |
| Security | helmet 8, hpp, cors |
| Compression | compression |
| Logging | pino 9 + pino-http |
| Rate limit | express-rate-limit 7 (+ rate-limit-redis, Redis optional) |
| Uploads | multer (memory storage) + AWS SDK v3 S3 presign |
| Payments | razorpay 2 |
| OTP | twilio 5 (Verify API) |
| Mail | nodemailer 6 |
| IDs | ulid 2 (prefixed string ids: `u_…`, `ord_…`, `p_…`) |

## Project layout

```
src/
  app.js              Express app (helmet, cors, body parsers, route mount, error handler)
  server.js           HTTP boot + graceful shutdown
  config/             env (Zod-validated), logger, database, redis
  utils/              ApiError, ApiResponse, asyncHandler, jwt, ids, pagination, phone
  middlewares/        auth, validate, error, rateLimit, requestId, clientHeaders, upload, notFound
  services/           External integrations (twilio, razorpay, shiprocket, s3, geocode, pincode, slack, mail)
  modules/<feature>/  Self-contained module: model.js, validation.js, service.js, controller.js, routes.js
  routes/index.js     Single mount point that composes all modules under /v1
```

Each module follows the same pattern: **model → validation (Zod) → service (business logic) → controller (thin) → routes (mount + middleware order)**.

## Modules

`auth` · `user` · `address` · `category` · `product` · `search` · `cart` · `coupon` · `wishlist` · `order` (with `checkout`, `tracking`, `returns`) · `payment` · `review` · `notification` · `bulkInquiry` · `support` (incl. `faq`) · `appConfig` (incl. `home`) · `upload` · `webhook`.

## Response envelopes

Success — passed through verbatim (the API spec is heterogeneous: some endpoints return the raw resource, some return `{ data, page }`, etc.). Helpers in `utils/ApiResponse.js` (`ok`, `created`, `noContent`, `paginated`) keep status codes consistent.

Errors — every non-2xx response goes through `errorHandler` and looks like:

```json
{
  "error": { "code": "INVALID_OTP", "message": "...", "field": "otp" },
  "requestId": "req_01H…"
}
```

Throw `ApiError.badRequest("CODE", "msg", { field })` etc. from any service.

## Running locally

```bash
cp .env.example .env      # fill MONGO_URI at minimum
npm install
npm run dev               # node --watch src/server.js
```

Then `GET http://localhost:4000/health`.

### Dev shortcuts

- OTP requires real Twilio Verify credentials (`TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_VERIFY_SERVICE_SID`). There is **no** dev bypass code — if Twilio is unconfigured, send/verify-otp return `500 OTP_SERVICE_UNAVAILABLE`.
- If Razorpay creds are not set, `placeOrder` returns a fake `order_dev_…` so the flow can be exercised end-to-end.
- If S3 creds are not set, the avatar / presign endpoints return a stub URL (`https://example.invalid/…`).
- Redis is opt-in (`REDIS_ENABLED=true`); rate limiting falls back to in-memory.

## Security baseline

- Helmet + HPP + CORS allowlist (`CORS_ORIGINS`).
- Per-endpoint rate limits matching `BACKEND_API.md §20` (send-otp 5/h/phone, verify-otp 10/h, suggestions 60/min/IP, products 120/min/user, everything else 240/min/user).
- JWT (jose) — RS256 when key pair present, HS256 fallback for dev. Refresh tokens are stored hashed (SHA-256) with TTL index for auto-expiry; rotation on every refresh; reuse detection revokes the whole token family.
- Webhook signature verification (`x-razorpay-signature`, Shiprocket shared secret) with `timingSafeEqual`. Idempotency by event id.
- Mongoose `sanitizeFilter` enabled globally to block operator injection.
- Errors never leak stack traces in production; request id surfaced on every response for trace correlation.

## Notes / next steps

- Stock decrement and coupon usage are wrapped in a Mongo transaction inside `placeOrder` (needs a replica set in prod; works on Atlas / `mongod --replSet`).
- Shiprocket / FCM integrations stub the network call when credentials are absent — real handlers are wired and ready to receive responses.
- Admin endpoints (CRUD for products, categories, coupons, banners, FAQs) are intentionally out of scope of the mobile spec; collections are exposed so a separate admin service can write to them.
