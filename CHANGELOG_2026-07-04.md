# Backend Changelog — 2026-07-04

Carnet backend (`huseni_hub_backend`). Node 20 + Express 5 + MongoDB (Mongoose 8).

This round focused on unblocking the mobile app and making **admin → app push
notifications work end-to-end**. No breaking API changes; all edits are additive.

---

## 1. Product sort — accept `popular`

**File:** `src/modules/product/product.validation.js`, `src/modules/product/product.service.js`

**Problem:** The app's product-listing sort dropdown defaults to `popular`
("Popularity"), but the `GET /v1/products` Zod schema only allowed
`relevance | price_asc | price_desc | newest | rating`. Every category / listing
screen crashed with:

> Invalid enum value. Expected 'relevance' | 'price_asc' | … , received 'popular'

**Fix:**
- Added `"popular"` to the `sort` enum in `listProductsSchema`.
- Added a `case "popular"` to `sortStage()` that ranks by `salesCount` desc
  (same ordering as the `relevance` default), so "Popularity" surfaces the
  best-selling products.

**Why this approach:** the app already ships the `popular` label; mapping it to
`salesCount` is the natural meaning of "popularity" and needs no app release.

---

## 2. Admin push notifications now reach the app (in-app feed fan-out)

**File:** `src/modules/admin/notifications/notifications.service.js`

**Problem:** When an admin sent a broadcast (`POST /v1/admin/notifications/send`
or `/schedule`), the service **only** dispatched FCM device push. It never wrote
to the per-user in-app notification feed (`GET /v1/notifications`, the app's
bell). So if FCM was not configured (see PUSH_SETUP), the broadcast reached
**nobody** and left no trace in the app.

**Fix:** Added `fanOutInApp(doc, audienceFilter)` which inserts one customer
`Notification` document (`type: "promotion"`) per targeted, non-blocked user, in
batches of 1000 via a streamed cursor + `insertMany({ ordered: false })`. It is
called after both:
- the immediate send path in `send()`, and
- the scheduled-dispatch path in `dispatchDuePushNotifications()`.

**Result:** Admin broadcast → users immediately see it in the app bell
(`GET /notifications`) **whether or not** FCM is set up. When FCM *is* set up,
they also get an OS-level push. Delivery is now guaranteed via at least one
channel.

**Scalability / safety notes:**
- Streamed cursor + batched `insertMany` keeps memory flat even for "all users".
- Wrapped in try/catch and logged — a feed-write hiccup can never fail the
  admin request (mirrors the existing best-effort FCM behaviour).
- Honours the same audience filter (`all` / `city` / `inactive` / `single`) and
  `isBlocked: false` guard used for FCM.

---

## 3. Already in place (verified, unchanged)

These were confirmed working during this pass and required **no** change:

- **FCM service** (`src/services/fcm.service.js`): lazy init from
  `FCM_SERVICE_ACCOUNT_JSON`, graceful disable when unset, 500-token batching,
  never throws. Production-grade.
- **Device-token endpoints**: `POST /v1/users/me/push-tokens`,
  `DELETE /v1/users/me/push-tokens/:token` + `pushTokens[]` on the User model.
- **Admin notifications API**: `send`, `schedule`, `history`, `audience-count`,
  `:id/stats`, `cancel`, and the admin bell feed (`/feed*`).
- **Scheduler** delivers due scheduled pushes (no external cron dependency).

---

## Deferred on request (NOT changed)

- **Twilio SMS / OTP** — left as-is (pending). No SMS provider wiring changed.
  `FCM_SERVICE_ACCOUNT_JSON` is the only push credential involved here.
- **Shiprocket** — left as-is (pending). No shipping integration touched.

---

## Env to set for OS-level push (optional; in-app feed works without it)

```
FCM_SERVICE_ACCOUNT_JSON=<service-account JSON string OR absolute path to the .json file>
```

Get it from Firebase Console → Project Settings → Service Accounts →
"Generate new private key". If unset, push is disabled cleanly and the in-app
feed still delivers. See `huseni_hub/PUSH_SETUP.md` for the full activation
guide (the app side needs the matching Firebase project too).

---

## How to verify

1. `npm run dev` (backend). No new env required for the in-app path.
2. Admin site → Notifications → compose → **Send now** (target: All users).
3. In the app, open the bell (Notifications screen) → the broadcast appears.
4. Product listing / any category screen → loads without the enum error; the
   sort sheet "Popularity" option works.
