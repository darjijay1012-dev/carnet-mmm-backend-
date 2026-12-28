# Carnet — Backend API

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
| OTP | MSG91 regular OTP API (v5, via `fetch`) |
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
  services/           External integrations (msg91, razorpay, shiprocket, s3, geocode, pincode, slack, mail)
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

### Local database (use this for development and testing)

The project's `.env` points at the **production** database and holds **live** Razorpay keys. These commands never read it:

```bash
npm run seed:local        # once: admin login, demo catalogue, a book in 3 colours
npm run dev:local         # API on :4000, photos on :4001, Razorpay stand-in on :4002
```

- Database: `carnet_local` on the MongoDB running on this computer. Any other host, or a live Razorpay key, stops the start-up (`scripts/local-env.mjs`).
- No email, push, Slack or courier messages are sent, and cron jobs are off.
- Product photos are stored in `tmp/local-uploads`, not the production bucket.
- Your own settings go in `.env.local` (gitignored). Put a `rzp_test_…` key pair there to try Razorpay's real test page.
- Admin panel: `npm run dev` in `carnet_mmm_admin` already talks to `localhost:4000`.
- App: `flutter run --dart-define=BASE_URL=http://localhost:4000` after `adb reverse tcp:4000 tcp:4000` and `adb reverse tcp:4001 tcp:4001`.

`npm test` includes end-to-end tests that create and drop their own `carnet_test_…` database on the same local MongoDB; they are skipped when it is not running.

### Dev shortcuts

- OTP goes through MSG91 (`MSG91_AUTH_KEY`, `MSG91_OTP_TEMPLATE_ID`). Outside production, setting `DEV_OTP_BYPASS=true` — or simply leaving MSG91 unconfigured — selects a dev provider that sends no SMS and accepts the fixed code `123456`. This can never happen in production: startup fails if MSG91 credentials are missing or if `DEV_OTP_BYPASS` is enabled while `NODE_ENV=production`.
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
