# Carnet — Backend API Specification

**Stack (recommended):** Node.js 20 LTS · Express 4 / NestJS 10 · MongoDB Atlas / PostgreSQL 16 · Redis 7 (cache + OTP) · Firebase Admin SDK (push) · Razorpay SDK · MSG91 OTP API · Shiprocket REST · AWS S3 / Cloudflare R2 (uploads)

**Base URL:** `https://api.carnet.app/v1`

**Content-Type:** `application/json` (multipart only for file uploads)

**Auth header:** `Authorization: Bearer <accessToken>`

**Error envelope** (every non-2xx response):

```json
{
  "error": {
    "code": "INVALID_OTP",
    "message": "The OTP you entered is incorrect or has expired.",
    "field": "otp",
    "details": {}
  },
  "requestId": "req_8gK4Lqp"
}
```

**Pagination envelope** (every list endpoint):

```json
{
  "data": [...],
  "page": { "cursor": "eyJfaWQiOiI2NTAyZTNh...", "hasMore": true, "limit": 20 }
}
```

---

## Table of contents

1. [Auth](#1-auth)
2. [User profile](#2-user-profile)
3. [Addresses](#3-addresses)
4. [Categories](#4-categories)
5. [Products](#5-products)
6. [Search](#6-search)
7. [Cart](#7-cart)
8. [Coupons & offers](#8-coupons--offers)
9. [Wishlist](#9-wishlist)
10. [Checkout & orders](#10-checkout--orders)
11. [Payments (Razorpay)](#11-payments-razorpay)
12. [Order tracking & returns](#12-order-tracking--returns)
13. [Reviews](#13-reviews)
14. [Notifications & push tokens](#14-notifications--push-tokens)
15. [Bulk order inquiries](#15-bulk-order-inquiries)
16. [Help, FAQ & support tickets](#16-help-faq--support-tickets)
17. [App config (banners, flags)](#17-app-config-banners-flags)
18. [File uploads](#18-file-uploads)
19. [Webhooks](#19-webhooks)
20. [JWT, refresh, security](#20-jwt-refresh-security)

---

## 1. Auth

Used by: `SplashScreen`, `EmailEntryScreen`, `SignupScreen`, `EmailOtpScreen`, `AuthInterceptSheet`.

**Email OTP is the only authentication factor.** There is no password and no SMS/phone
verification — the mobile number is collected at signup as a delivery and contact detail and
is never used to prove identity. Signup and sign-in share the same two endpoints and differ
only by `purpose`.

Codes are generated with `crypto.randomInt`, stored only as a salted SHA-256 hash, and
delivered over SMTP (nodemailer). A code is single-use and valid only against the
`sessionId` that issued it.

### 1.1 Request a code

`POST /auth/email/request-otp` · **No auth**

```json
{ "email": "you@example.com", "purpose": "login" }
```

For signup, `profile` is required (and rejected on `login` — accepting it there would let an
unauthenticated request overwrite a returning user's profile):

```json
{
  "email": "you@example.com",
  "purpose": "signup",
  "profile": { "name": "Dharmesh Vaghela", "phone": "+919876543210" }
}
```

Existence is checked here rather than at verify time, so the customer learns they picked the
wrong flow before waiting on an email. Rate limit: 5 requests / address / 15 min.

```json
{
  "sessionId": "ve_8K2gHpL...",
  "expiresIn": 600,
  "maskedEmail": "you***@example.com",
  "resendAfter": 60,
  "purpose": "login"
}
```

Errors: `VALIDATION_ERROR` (400), `EMAIL_IN_USE` (409, signup on an existing address),
`PHONE_IN_USE` (409), `ACCOUNT_NOT_FOUND` (404, login on an unknown address),
`RATE_LIMITED` (429), `MAIL_SEND_FAILED` (502).

### 1.2 Resend a code

`POST /auth/email/resend-otp` · **No auth**

```json
{ "sessionId": "ve_8K2gHpL..." }
```

Issues a **new** code for the same session — only the hash of the original was stored, so it
is unrecoverable by design. Returns the same shape as 1.1.

Errors: `INVALID_SESSION` (400), `OTP_COOLDOWN` (429, with `details.retryAfter` seconds).

### 1.3 Verify a code

`POST /auth/email/verify-otp` · **No auth**

```json
{ "sessionId": "ve_8K2gHpL...", "email": "you@example.com", "otp": "948236" }
```

On a `signup` session the account is created here from the profile captured in 1.1 — there is
no separate profile-setup step. On a `login` session the existing account is opened. Either
way a JWT pair is minted and the refresh token persisted.

```json
{
  "user": {
    "id": "u_01HEX...",
    "email": "you@example.com",
    "emailVerified": true,
    "name": "Dharmesh Vaghela",
    "phone": "+919876543210",
    "isProfileComplete": true,
    "createdAt": "2026-09-23T10:24:30.000Z"
  },
  "tokens": {
    "accessToken": "eyJhbGciOi...",
    "refreshToken": "eyJhbGciOi...",
    "accessExpiresIn": 900,
    "refreshExpiresIn": 2592000
  },
  "isNewUser": true
}
```

Errors: `INVALID_OTP` (400, also covers expired/consumed/unknown sessions — with
`details.attemptsRemaining` while attempts are left), `MAX_ATTEMPTS_EXCEEDED` (429 after 5
wrong codes, with `details.lockoutUntil`), `EMAIL_IN_USE` (409), `ACCOUNT_BLOCKED` (403).

### 1.3 Refresh access token

`POST /auth/refresh` · **Refresh-token bearer**

```json
{ "refreshToken": "eyJhbGciOi..." }
```

```json
{
  "accessToken": "eyJhbGciOi...",
  "refreshToken": "eyJhbGciOi...",
  "accessExpiresIn": 900,
  "refreshExpiresIn": 2592000
}
```

Rotate refresh on every call (revoke old `jti`). Errors: `INVALID_REFRESH` (401).

### 1.4 Logout

`POST /auth/logout` · **JWT**

```json
{ "refreshToken": "eyJhbGciOi..." }
```

Server: revoke `jti`, remove device push token. Returns `204 No Content`.

### 1.5 Bootstrap (splash → app)

`GET /auth/me` · **JWT**

Used by SplashScreen to decide route. Returns the same `user` envelope as 1.2 plus `flags` for client-side routing.

```json
{
  "user": { "id": "u_01HEX...", "phone": "+91...", "name": "Salim Husain", "isProfileComplete": true },
  "flags": { "onboardingCompleted": true, "maintenance": false, "forceUpdate": false }
}
```

---

## 2. User profile

Used by: `ProfileSetupScreen`, `ProfileScreen`, `EditProfileScreen`.

### 2.1 Get profile

`GET /users/me` · **JWT**

```json
{
  "id": "u_01HEX...",
  "name": "Salim Husain",
  "email": "salim.h@example.com",
  "phone": "+919876543210",
  "phoneVerified": true,
  "dob": "1992-03-12",
  "gender": "male",
  "pincode": "389001",
  "city": "Godhra",
  "state": "Gujarat",
  "avatarUrl": "https://cdn.carnet.app/avatars/u_01HEX....jpg",
  "stats": { "orders": 12, "wishlist": 7, "addresses": 2, "activeOrders": 2 },
  "createdAt": "2026-04-02T09:31:11.000Z"
}
```

### 2.2 Set up profile (post-OTP)

`PUT /users/me` · **JWT**

```json
{
  "name": "Salim Husain",
  "email": "salim.h@example.com",
  "pincode": "389001"
}
```

Server: validate pincode via India Post API, derive city/state, set `isProfileComplete = true`. Returns updated user.

### 2.3 Update profile

`PATCH /users/me` · **JWT**

```json
{ "name": "Salim Husain", "email": "...", "dob": "1992-03-12", "gender": "male" }
```

### 2.4 Update phone (with OTP re-verify)

`POST /users/me/change-phone` · **JWT**

```json
{ "newPhone": "+919812345678", "otp": "843910", "sessionId": "ve_..." }
```

### 2.5 Upload avatar

`POST /users/me/avatar` · **JWT** · multipart/form-data

```
file: <jpg/png, max 4MB>
```

Server: upload to S3 `users/{userId}/avatar.jpg`, update `avatarUrl`.

```json
{ "avatarUrl": "https://cdn.carnet.app/avatars/u_01HEX....jpg" }
```

---

## 3. Addresses

Used by: `AddressesScreen` (manage), `AddressSelectScreen` (checkout), `AddAddressScreen`.

### 3.1 List addresses

`GET /addresses` · **JWT** → `{ "data": [...] }`

```json
{
  "data": [
    {
      "id": "addr_01HEX...",
      "type": "home",
      "name": "Salim Husain",
      "phone": "+919876543210",
      "line1": "12, Limdi Falia",
      "line2": null,
      "landmark": "Near M.A. Art",
      "city": "Godhra",
      "state": "Gujarat",
      "pincode": "389001",
      "country": "IN",
      "latitude": 22.7757,
      "longitude": 73.6196,
      "isDefault": true,
      "estimatedDelivery": { "minHours": 6, "maxHours": 36, "label": "Delivers Tomorrow" }
    }
  ]
}
```

### 3.2 Create

`POST /addresses` · **JWT**

```json
{
  "type": "home",
  "name": "Salim Husain",
  "phone": "+919876543210",
  "line1": "12, Limdi Falia",
  "line2": null,
  "landmark": "Near M.A. Art",
  "city": "Godhra",
  "state": "Gujarat",
  "pincode": "389001",
  "latitude": 22.7757,
  "longitude": 73.6196,
  "isDefault": true
}
```

### 3.3 Update / delete / set-default

- `PUT /addresses/:id`
- `DELETE /addresses/:id`
- `POST /addresses/:id/set-default`

### 3.4 Reverse geocode (for "Use Current Location")

`GET /addresses/reverse-geocode?lat=22.77&lng=73.62` · **JWT**

```json
{
  "line1": "Limdi Falia",
  "city": "Godhra",
  "state": "Gujarat",
  "pincode": "389001",
  "landmark": "Near M.A. Art"
}
```

Server proxies Google Geocoding (key never exposed to client).

### 3.5 Pincode serviceability

`GET /addresses/pincode/:pincode/serviceability` · **public**

```json
{
  "serviceable": true,
  "city": "Godhra",
  "state": "Gujarat",
  "deliveryDays": 1,
  "codAvailable": true
}
```

---

## 4. Categories

Used by: `HomeScreen` (horizontal chips), `CategoriesScreen` (grid), `SubCategoryScreen`.

### 4.1 List top-level categories

`GET /categories` · **public**

```json
{
  "data": [
    {
      "id": "cat_school",
      "slug": "school",
      "name": "School Stationery",
      "icon": "school",
      "tint": "cream",
      "productCount": 247,
      "subcategories": [
        { "id": "sub_notebooks", "slug": "notebooks", "name": "Notebooks", "productCount": 78 }
      ]
    }
  ]
}
```

Cache 1 hour at edge (Cloudflare/CDN).

### 4.2 Get one

`GET /categories/:slug` · **public**

Same shape, includes `breadcrumb`, `featuredBanner`, and 8 promoted products.

---

## 5. Products

Used by: `HomeScreen` (best sellers, new arrivals, offers), `ProductListingScreen`, `SubCategoryScreen`, `ProductDetailScreen`, `WishlistScreen`, `OffersScreen`.

### 5.1 List

`GET /products` · **public**

Query: `category=school&subcategory=notebooks&q=spiral&minPrice=0&maxPrice=500&brand=Classmate,Reynolds&rating=4&sort=relevance|price_asc|price_desc|newest|rating&cursor=...&limit=20`

```json
{
  "data": [
    {
      "id": "p_01HEX...",
      "slug": "classmate-spiral-a5-200",
      "name": "Classmate Spiral Notebook A5 — 200 Pages",
      "brand": "Classmate",
      "categoryId": "cat_school",
      "subcategoryId": "sub_notebooks",
      "mrp": 120,
      "salePrice": 85,
      "discountPercent": 29,
      "stock": 12,
      "rating": 4.2,
      "reviewCount": 124,
      "images": [
        "https://cdn.carnet.app/p/01HEX/1.jpg",
        "https://cdn.carnet.app/p/01HEX/2.jpg"
      ],
      "thumbnail": "https://cdn.carnet.app/p/01HEX/thumb.jpg",
      "badges": ["29% OFF", "NEW"],
      "isNew": false,
      "isOutOfStock": false,
      "optionGroups": [
        { "key": "size", "label": "Size", "style": "buttons", "note": "", "values": [{ "value": "A4", "hex": null, "images": [] }, { "value": "A5", "hex": null, "images": [] }] },
        { "key": "lines", "label": "Lines", "style": "list", "note": "", "values": [{ "value": "Single line", "hex": null, "images": [] }] },
        { "key": "color", "label": "Colour", "style": "colors", "note": "", "values": [
          { "value": "Red", "hex": "#D42B3C", "images": ["https://cdn.carnet.app/p/01HEX/red.jpg"] },
          { "value": "Blue", "hex": "#2B5CD4", "images": ["https://cdn.carnet.app/p/01HEX/blue.jpg"] }
        ] }
      ],
      "variants": [
        { "id": "v_1", "name": "A4 · Single line · Red", "type": "option", "options": { "size": "A4", "lines": "Single line", "color": "Red" }, "salePrice": 135, "mrp": 180, "stock": 12 },
        { "id": "v_2", "name": "A5 · Single line · Blue", "type": "option", "options": { "size": "A5", "lines": "Single line", "color": "Blue" }, "salePrice": 85, "mrp": 120, "stock": 8 }
      ],
      "tags": ["best-seller", "back-to-school"]
    }
  ],
  "page": { "cursor": "...", "hasMore": true, "limit": 20 },
  "facets": {
    "brands": [{ "value": "Classmate", "count": 42 }],
    "priceBuckets": [{ "min": 0, "max": 100, "count": 30 }],
    "ratings": [{ "value": 4, "count": 56 }]
  }
}
```

**Size, lines, colour and other choices.** `optionGroups` lists what the product comes in. A group with one value is a fact about it ("Single line"); a group with more is something the customer chooses. Each combination the shop sells is one entry in `variants`, with `options` giving its value in every group, and with its own price, MRP and stock. A combination that is not listed is not sold. Photos belong to the colour, or to the design in a group with `style: "photos"`. The product's own `mrp`/`salePrice` are the cheapest variant's and its `stock` is the sum. When no group has more than one value there are no variants, and the product is bought directly.

The shop can make up its own groups (`key` starts with `own`). `style` says how the customer picks: `buttons`, `colors` (dots, `hex`), `list` (a dropdown) or `photos`. `note` is the shop's explanation, shown under the label.

`textFields` is what the customer writes themselves, e.g. `[{ "key": "own_2", "label": "Name to print", "note": "", "required": true, "max": 20 }]`. It has no stock or price of its own. Send it as `texts` when adding to the cart (7.2).

Products saved with colours only (before sizes and lines existed) are described in the same way: one `color` group, and variants with `options: { "color": "Red" }`.

### 5.2 Featured collections (home rails)

`GET /products/collections` · **public**

```json
{
  "collections": [
    {
      "key": "best_sellers",
      "title": "Best Sellers",
      "products": [/* 8 ProductCard items */]
    },
    { "key": "new_arrivals", "title": "New Arrivals", "products": [...] },
    { "key": "back_to_school", "title": "Back to School", "products": [...] }
  ]
}
```

### 5.3 Detail

`GET /products/:id` · **public**

Adds: `description`, `specifications` (key/value array), `features`, `relatedProducts[8]`, `breadcrumb`, `freeShippingAt` (₹500), `returnPolicyDays`.

### 5.4 Related

`GET /products/:id/related` · **public** → same product card shape, 8 items.

### 5.5 Ratings breakdown

`GET /products/:id/rating-breakdown` · **public**

```json
{
  "average": 4.2,
  "total": 124,
  "buckets": { "5": 68, "4": 22, "3": 6, "2": 2, "1": 2 }
}
```

---

## 6. Search

Used by: `SearchScreen`, `SearchResultsScreen`.

### 6.1 Suggestions

`GET /search/suggestions?q=geo` · **public**

```json
{
  "suggestions": [
    { "type": "product", "id": "p_01HEX...", "label": "Geometry Box Premium Set" },
    { "type": "category", "id": "cat_school", "label": "School Stationery" },
    { "type": "query", "label": "geometry box" }
  ]
}
```

### 6.2 Recent searches (user-scoped)

- `GET /search/recent` → `{ "data": ["geometry box", "classmate notebook"] }`
- `DELETE /search/recent` → clear all
- (writes are implicit on hitting `/products?q=...`)

### 6.3 Trending (global, cached hourly)

`GET /search/trending` → `{ "data": ["Classmate Notebook", "Geometry Box", ...] }`

---

## 7. Cart

Used by: `CartScreen`, `ProductDetailScreen` (Add to Cart sheet), `HomeScreen` ("Add" button), `WishlistScreen` ("Add All to Cart").

### 7.1 Get cart

`GET /cart` · **JWT**

```json
{
  "cartId": "cart_01HEX...",
  "items": [
    {
      "id": "ci_01...",
      "productId": "p_01HEX...",
      "variantId": "v_1",
      "name": "Classmate Spiral Notebook A5 — 200 Pages",
      "brand": "Classmate",
      "variantLabel": "Single Line · A5",
      "thumbnail": "https://cdn.carnet.app/p/01HEX/thumb.jpg",
      "unitPrice": 85,
      "mrp": 120,
      "qty": 2,
      "lineTotal": 170,
      "stock": 12
    }
  ],
  "summary": {
    "subtotal": 625,
    "delivery": 40,
    "discount": 50,
    "appliedCouponCode": "BACK20",
    "total": 615,
    "currency": "INR",
    "estimatedDelivery": "Tomorrow by 8 PM"
  }
}
```

### 7.2 Add item

`POST /cart/items` · **JWT**

```json
{ "productId": "p_01HEX...", "variantId": "v_1", "qty": 2, "texts": { "own_2": "Ali Khan" } }
```

`texts` is only for a product with `textFields`. Lines with different texts stay apart but share one stock. The cart and the order return them as `texts: [{ key, label, value }]`, and they are also part of `variantLabel` ("A4 · Hard cover · Name to print: Ali Khan"). `POST /cart/merge` takes `texts` per item too.

Error `CHOICE_REQUIRED` (400): the product comes in sizes, colours… and `variantId` is missing, or a required text is.

### 7.3 Update qty

`PATCH /cart/items/:itemId`

```json
{ "qty": 3 }
```

### 7.4 Remove item

`DELETE /cart/items/:itemId`

### 7.5 Clear cart

`DELETE /cart`

### 7.6 Apply / remove coupon

- `POST /cart/coupon` body `{ "code": "BACK20" }`
- `DELETE /cart/coupon`

Server validates: minOrder, max-cap, expiry, eligible categories.

---

## 8. Coupons & offers

Used by: `CouponScreen`, `OffersScreen`, `ProfileScreen` (My Coupons badge).

### 8.1 Available for me

`GET /coupons/available` · **JWT** (current cart context applied)

```json
{
  "data": [
    {
      "code": "BACK20",
      "title": "20% off on School Stationery",
      "description": "Max ₹100 off",
      "minOrder": 250,
      "maxDiscount": 100,
      "expiresAt": "2026-05-31T23:59:59Z",
      "eligible": true,
      "applied": true
    }
  ]
}
```

### 8.2 Validate a manual code

`POST /coupons/validate`

```json
{ "code": "BACK20" }
```

```json
{ "valid": true, "discount": 50, "newTotal": 615 }
```

### 8.3 Active offers (home Flash Sale, banners)

`GET /offers` · **public**

```json
{
  "flashSale": {
    "title": "Up to 40% off Art Supplies",
    "endsAt": "2026-05-17T22:00:00Z",
    "ctaCollection": "art_flash"
  },
  "banners": [
    { "id": "bn_01", "imageUrl": "https://cdn.../banner.jpg", "deepLink": "/categories/school", "title": "Back to School" }
  ]
}
```

---

## 9. Wishlist

Used by: `WishlistScreen`, every `ProductCard` heart icon, `ProductDetailScreen` heart, `OffersScreen`.

- `GET /wishlist` → `{ "data": [Product card items], "count": 7 }`
- `POST /wishlist` body `{ "productId": "p_..." }`
- `DELETE /wishlist/:productId`
- `POST /wishlist/move-all-to-cart` → moves every wishlist item into cart, returns new cart.

---

## 10. Checkout & orders

Used by: `AddressSelectScreen` → `PaymentScreen` → `ProcessingScreen` / `CodConfirmScreen` → `ConfirmationScreen`. Also `OrdersScreen`, `OrderDetailScreen`.

### 10.1 Quote (delivery + coupons applied)

`POST /checkout/quote` · **JWT**

```json
{ "addressId": "addr_01HEX...", "couponCode": "BACK20" }
```

```json
{
  "items": [...],
  "subtotal": 625,
  "delivery": 40,
  "discount": 50,
  "total": 615,
  "codAvailable": true,
  "estimatedDelivery": "Tomorrow by 8 PM",
  "paymentMethods": [
    { "id": "online", "label": "Online Payment", "providers": ["upi", "cards", "netbanking", "wallets"] },
    { "id": "cod", "label": "Cash on Delivery" }
  ]
}
```

### 10.2 Place order

`POST /orders` · **JWT**

```json
{
  "addressId": "addr_01HEX...",
  "couponCode": "BACK20",
  "payment": { "method": "online" }
}
```

COD: the order is created at once with status `placed` and the cart is emptied.

Online: **no order is created yet.** The server opens a Razorpay order, sets the stock aside and keeps the priced order in the `checkouts` collection. The response describes that future order (its `id` and `orderNumber` do not change). The order document is created when the payment is confirmed (`/payments/verify`, the `payment.captured` webhook, or the reconciliation jobs), and only then are the paid items taken out of the cart and the coupon used up. A payment not completed within 30 minutes is given up and its stock returned.

Errors: `ALREADY_PAID` (409) when an earlier payment by this customer turns out to have succeeded; `CHOICE_UNAVAILABLE` (400) when the size, colour… in the cart is no longer sold.

```json
{
  "order": {
    "id": "ord_01HEX...",
    "orderNumber": "CN-028491",
    "status": "pending_payment",
    "items": [...],
    "subtotal": 625, "delivery": 40, "discount": 50, "total": 615,
    "address": {...},
    "payment": { "method": "online", "status": "pending" },
    "placedAt": "2026-05-17T11:30:00Z"
  },
  "razorpay": {
    "orderId": "order_NhBcK91Lx...",
    "amount": 61500,
    "currency": "INR",
    "keyId": "rzp_live_xxx",
    "prefill": { "contact": "+919876543210", "name": "Salim Husain", "email": null },
    "theme": { "color": "#E8A020" },
    "notes": { "internalOrderId": "ord_01HEX..." }
  }
}
```

For COD response, omit `razorpay` and return `status: "placed"`.

### 10.3 List my orders

`GET /orders?status=all|active|delivered|cancelled|returns&cursor=...` · **JWT**

```json
{
  "data": [
    {
      "id": "ord_01HEX...",
      "orderNumber": "CN-028491",
      "thumbnail": ["https://cdn.../t1.jpg", "..."],
      "items": 4,
      "total": 615,
      "status": "out_for_delivery",
      "statusLabel": "Out for Delivery",
      "paymentMethod": "online",
      "placedAt": "2026-05-15T11:30:00Z",
      "expectedDelivery": "2026-05-17T19:00:00Z",
      "active": true
    }
  ],
  "page": { "cursor": "...", "hasMore": false }
}
```

### 10.4 Order detail

`GET /orders/:id` · **JWT**

Adds: `items[]` with snapshot of name/brand/thumb/qty/price, `payment` (txn ids, refundedAt), `timeline[]` (placed/confirmed/packed/dispatched/ofd/delivered with timestamps), `deliveryAgent { name, phone, rating, avatarUrl }`, `awb`, `invoiceUrl`.

### 10.5 Cancel

`POST /orders/:id/cancel` · **JWT**

```json
{ "reason": "ordered_by_mistake", "notes": "Wrong size" }
```

Allowed when `status in [pending_payment, placed, confirmed, packed]`. Refund kicked off if online.

### 10.6 Reorder

`POST /orders/:id/reorder` → returns updated cart.

### 10.7 Invoice

`GET /orders/:id/invoice.pdf` · **JWT** → application/pdf

---

## 11. Payments (Razorpay)

Used by: `ProcessingScreen`, `PaymentScreen` (online + COD), confirmation.

### 11.1 Verify payment signature (after Razorpay checkout success)

`POST /payments/verify` · **JWT**

```json
{
  "orderId": "ord_01HEX...",
  "razorpayOrderId": "order_NhBcK91Lx...",
  "razorpayPaymentId": "pay_NhBcKAbCd...",
  "razorpaySignature": "9ef4dffaf8...c"
}
```

Server: `crypto.createHmac('sha256', secret).update(orderId + '|' + paymentId).digest('hex')` must equal `signature`. On match, flip order to `placed`, payment to `paid`, fire-and-forget Shiprocket create-order.

```json
{
  "order": { "id": "ord_01HEX...", "status": "placed", "payment": { "status": "paid" } }
}
```

Errors: `INVALID_SIGNATURE` (400), `ORDER_ALREADY_PROCESSED` (409).

### 11.2 Confirm COD

`POST /payments/cod-confirm` · **JWT**

```json
{ "orderId": "ord_01HEX...", "agreed": true }
```

### 11.3 Cancel pending payment

`POST /payments/cancel`

```json
{ "orderId": "ord_01HEX...", "reason": "user_dismissed" }
```

Puts the stock back. There is no order to cancel and the cart was never changed. Razorpay is asked first: if the payment did go through, the order is placed instead and the response says `paymentStatus: "paid"`. A payment the bank confirms after this still becomes an order.

```json
{ "order": { "id": "ord_01HEX...", "status": "cancelled", "paymentStatus": "cancelled" }, "restored": true }
```

### 11.4 Refund status

`GET /payments/:paymentId/refund` · **JWT** → `{ "status": "processed", "amount": 615, "expectedBy": "..." }`

---

## 12. Order tracking & returns

Used by: `OrderTrackingScreen`, `OrderDetailScreen`, `ReturnScreen`, `CancelOrderModal`.

### 12.1 Live tracking (Shiprocket-backed, server cached 60s)

`GET /orders/:id/tracking` · **JWT**

```json
{
  "awb": "SR8290183928",
  "courier": "Shiprocket Surface",
  "currentStatus": "out_for_delivery",
  "etaAt": "2026-05-17T19:00:00Z",
  "agent": {
    "name": "Riyaz Khan",
    "phone": "+919812000000",
    "rating": 4.9,
    "initials": "RK"
  },
  "currentLocation": { "lat": 22.78, "lng": 73.61, "label": "2.3 km away" },
  "timeline": [
    { "label": "Order Placed", "at": "2026-05-14T11:30:00Z", "done": true },
    { "label": "Confirmed", "at": "2026-05-14T12:15:00Z", "done": true },
    { "label": "Packed", "at": "2026-05-15T09:00:00Z", "done": true },
    { "label": "Dispatched", "at": "2026-05-15T14:00:00Z", "done": true },
    { "label": "Out for Delivery", "at": "2026-05-17T08:00:00Z", "active": true },
    { "label": "Delivered", "upcoming": true }
  ],
  "externalTrackingUrl": "https://shiprocket.co/tracking/SR8290183928"
}
```

### 12.2 Request return

`POST /orders/:id/returns` · **JWT** · multipart for photos

```json
{
  "items": [{ "orderItemId": "oi_01...", "qty": 2 }],
  "reason": "damaged_on_arrival",
  "notes": "The notebook cover was bent..."
}
```

Plus `photos[]` up to 4 (max 4MB each).

### 12.3 Return status

`GET /orders/:id/returns/:returnId` · **JWT**

---

## 13. Reviews

Used by: `ProductDetailScreen` (read), `WriteReviewScreen` (write).

### 13.1 List reviews

`GET /products/:id/reviews?sort=newest|highest|lowest&rating=5&cursor=...&limit=10` · **public**

```json
{
  "data": [
    {
      "id": "rv_01...",
      "userName": "Riya M.",
      "userInitial": "R",
      "rating": 5,
      "title": null,
      "text": "Excellent quality! Paper is smooth...",
      "photos": ["https://cdn.../rv1.jpg"],
      "verifiedPurchase": true,
      "createdAt": "2026-05-12T08:30:00Z"
    }
  ],
  "page": { ... }
}
```

### 13.2 Submit a review

`POST /products/:id/reviews` · **JWT** · multipart for photos

```json
{
  "orderId": "ord_01HEX...",
  "rating": 5,
  "text": "Good paper quality, smooth writing..."
}
```

Server: enforce one review per (user, product, order). Auto-approve on first review or mark `pending_moderation` if user is flagged.

### 13.3 Edit / delete

- `PUT /products/:id/reviews/:reviewId`
- `DELETE /products/:id/reviews/:reviewId`

---

## 14. Notifications & push tokens

Used by: `NotificationsScreen`, app startup (register token), home bell icon.

### 14.1 List

`GET /notifications?cursor=...` · **JWT**

```json
{
  "data": [
    {
      "id": "n_01...",
      "type": "order_dispatched",
      "iconKey": "box",
      "tintKey": "success",
      "title": "Order #CN-028491 dispatched",
      "body": "Your order has been picked up by our delivery partner.",
      "deepLink": "/order/CN-028491/track",
      "read": false,
      "createdAt": "2026-05-17T15:25:00Z"
    }
  ],
  "unreadCount": 2,
  "page": { ... }
}
```

### 14.2 Mark read

- `POST /notifications/:id/read`
- `POST /notifications/mark-all-read`

### 14.3 Register / unregister push token (FCM)

- `POST /users/me/push-tokens` body `{ "platform": "android|ios", "token": "fcm_token_xxx", "appVersion": "1.0.0" }`
- `DELETE /users/me/push-tokens/:token`

### 14.4 Notification preferences

`GET /users/me/notification-preferences` · **JWT**
`PATCH /users/me/notification-preferences`

```json
{ "orderUpdates": true, "promotions": true, "newArrivals": false }
```

---

## 15. Bulk order inquiries

Used by: `BulkOrderScreen` and home "Bulk Orders" banner.

### 15.1 Submit inquiry

`POST /bulk-inquiries` · **JWT or public**

```json
{
  "name": "Salim Husain",
  "institution": "Godhra Public School",
  "productsNeeded": "200 notebooks, 50 geometry boxes...",
  "quantity": "500+",
  "requiredBy": "2026-06-15",
  "phone": "+919876543210",
  "email": null,
  "notes": null
}
```

Server: store + email staff (`bulk@carnet.app`) + Slack webhook. Returns `{ "id": "bi_...", "status": "received" }`.

### 15.2 List my inquiries

`GET /bulk-inquiries/me` · **JWT** → list (status: received|contacted|quoted|closed).

---

## 16. Help, FAQ & support tickets

Used by: `HelpScreen`.

### 16.1 FAQ

`GET /faqs?category=delivery|orders|payments|returns` · **public**

```json
{
  "data": [
    { "id": "faq_01", "question": "How can I track my order?", "answer": "Go to My Orders..." }
  ]
}
```

### 16.2 Create support ticket

`POST /support/tickets` · **JWT**

```json
{
  "subject": "Wrong item delivered",
  "orderId": "ord_01HEX...",
  "category": "delivery|payment|return|other",
  "message": "I received the wrong product...",
  "attachments": ["s3://uploads/u_01HEX/.../1.jpg"]
}
```

### 16.3 List my tickets / messages

- `GET /support/tickets` → list of my tickets
- `GET /support/tickets/:id` → ticket + thread
- `POST /support/tickets/:id/messages` body `{ "message": "...", "attachments": [] }`

### 16.4 Contact channels

`GET /support/channels` · **public**

```json
{
  "whatsapp": "+919876543210",
  "phone": "+912672123456",
  "phoneHours": "10am – 9pm",
  "email": "help@carnet.app",
  "responseSla": "Within 24h"
}
```

---

## 17. App config (banners, flags)

Used by: `HomeScreen`, `SplashScreen`, `AboutScreen`.

### 17.1 Bootstrap config

`GET /config` · **public** (cache 60 s)

Cached for 60 seconds, not 5 minutes: `payments` below is live store configuration, and an
admin switching the store to prepaid-only should not watch COD orders keep arriving for the
rest of a five-minute window.

```json
{
  "minSupportedVersion": "1.0.0",
  "forceUpdate": false,
  "maintenance": { "active": false, "message": null },
  "featureFlags": { "guestCheckout": false, "wishlistShare": true },
  "limits": {
    "cartMaxItems": 50,
    "cartMaxQtyPerItem": 10,
    "minOrderValue": 0,
    "freeDeliveryAbove": 499,
    "codLimit": 5000
  },
  "payments": {
    "mode": "both",
    "codEnabled": true,
    "onlineEnabled": true,
    "codMinOrder": 0,
    "codMaxOrder": 5000,
    "codDisabledMessage": null,
    "onlineDisabledMessage": null
  },
  "store": {
    "name": "Carnet MMM",
    "address": "Pinjarwad M.G. Road, Godhra – 389001",
    "phone": "+919876543210",
    "hours": "Mon – Sat · 10 AM – 9 PM",
    "lat": 22.7757,
    "lng": 73.6196,
    "directionsUrl": "https://maps.google.com/?q=..."
  },
  "policies": {
    "tos": "https://carnet.app/tos",
    "privacy": "https://carnet.app/privacy",
    "refund": "https://carnet.app/refund"
  }
}
```

**`payments` is the single source of truth for which methods checkout may offer.** It is
derived from `Settings.payments` in the admin panel by
`modules/admin/settings/paymentPolicy.js`, and the same resolver backs
`POST /checkout/quote` and enforcement in `POST /orders`. `mode` is what the store owner
sets (`both` | `cod_only` | `prepaid_only`); `codEnabled` / `onlineEnabled` are derived from
it and are never stored.

`limits.codLimit` is **deprecated** — it mirrors `payments.codMaxOrder` so app builds older
than this release keep working. New clients read `payments`.

Clients must treat a missing `payments` block as "both methods available": a failed config
fetch must never leave the app unable to place an order. The server enforces the real policy
regardless, returning `COD_UNAVAILABLE` / `ONLINE_PAYMENT_UNAVAILABLE` (409) on `POST /orders`.

### 17.2 Home banners / hero carousel

`GET /home/banners` · **public**

```json
{
  "hero": [
    { "id": "bn_01", "title": "Back to School", "subtitle": "Up to 30% Off", "tag": "STUDENT SALE", "imageUrl": "...", "deepLink": "/products?collection=back_to_school", "theme": "navy" }
  ],
  "promoTiles": [...]
}
```

A banner's `layout` is `picture` (artwork under the search box) or `header` (the whole top of the
page in one colour; `look` has its colours and how the picture stands). The first live banner
decides which: `hero` is either that one header, or all the live pictures. Headers are only sent to
an app that asks with `?headers=1`; without it they are left out and the next picture is shown.

`GET /config` → `look.productPage` is `classic` or `colour`: whether a product's photo stands on a
colour. Every product card carries that colour as `backdrop` (chosen by the shop, else automatic).

---

## 18. File uploads

Used by: avatar, return photos, review photos, ticket attachments.

### 18.1 Pre-signed upload URL (preferred)

`POST /uploads/presign` · **JWT**

```json
{ "purpose": "review|return|ticket|avatar", "contentType": "image/jpeg", "size": 1543210 }
```

```json
{
  "uploadUrl": "https://s3.ap-south-1.amazonaws.com/...",
  "method": "PUT",
  "headers": { "Content-Type": "image/jpeg" },
  "fileKey": "uploads/u_01HEX/2026/05/abc.jpg",
  "publicUrl": "https://cdn.carnet.app/uploads/u_01HEX/2026/05/abc.jpg",
  "expiresIn": 600
}
```

Client uploads directly to S3, then submits `fileKey`/`publicUrl` with the parent request (review, return, ticket).

### 18.2 Direct upload fallback

`POST /uploads` · **JWT** · multipart → returns same shape (skip presign step).

---

## 19. Webhooks

**Inbound** (server receives):

### 19.1 Razorpay events

`POST /webhooks/razorpay` · **HMAC SHA256 via `X-Razorpay-Signature`**

Events handled: `payment.captured`, `payment.failed`, `refund.processed`, `order.paid`. Idempotent by `event.id`.

### 19.2 Shiprocket tracking

`POST /webhooks/shiprocket` · **shared secret in header**

Pushes status updates → updates `orders.timeline`, fires FCM via `notifications.send`.

**Outbound** (server fires): order placed, dispatched, OFD, delivered → FCM + WhatsApp Business API + transactional email (SendGrid/Resend).

---

## 20. JWT, refresh, security

### Tokens

- **Access token** — RS256 signed, 15 min TTL.
  - `iss`: `carneth`, `aud`: `carnet-app`, `sub`: userId, `jti`, `iat`, `exp`.
  - Claims: `phone`, `name`, `roles: ["user"]`.
- **Refresh token** — RS256, 30 day TTL, stored hashed in Redis (`auth:refresh:{userId}:{jti}`). Rotated every refresh; revoked on logout.

### Public/private keypair

```
RSA 2048 — public key served at GET /.well-known/jwks.json for any downstream service.
```

### Flutter side

- Store in `flutter_secure_storage` (Keychain / Keystore).
- Dio interceptor refreshes on 401, queues concurrent requests behind a single refresh.

### Rate limits (Redis token-bucket)

| Endpoint | Window | Limit |
|---|---|---|
| `/auth/email/request-otp` | 15 min | 5 / email |
| `/auth/email/resend-otp` | 15 min | 5 / session (plus a 60s per-session cooldown) |
| `/auth/email/verify-otp` | 15 min | 20 / email (the real brute-force guard is the 5-attempt lockout on the session) |
| `/search/suggestions` | 1 min | 60 / IP |
| `/products` | 1 min | 120 / user |
| Everything else | 1 min | 240 / user |

### Headers required

- `X-App-Version: 1.0.0+1`
- `X-Platform: android|ios`
- `X-Device-Id: <stable uuid>` (for analytics + abuse heuristics)
- `Accept-Language: en-IN|hi-IN|gu-IN`

### CORS

App is mobile-only; web admin runs from `admin.carnet.app` — explicit allowlist on the API.

### Encryption / PII

- Phone numbers stored E.164.
- Address line + landmark **column-level encrypted at rest** (AES-256-GCM via AWS KMS / pgcrypto).
- PCI: card data never touches our servers — Razorpay handles the checkout iframe.
- MSG91 owns the OTP lifecycle: we never store the OTP. Only per-phone failed-attempt
  counters live in Mongo (`OtpAttempt`, TTL-cleaned).

---

## Quick reference — per-screen API calls

| Screen | APIs used |
|---|---|
| SplashScreen | `GET /auth/me`, `GET /config` |
| OnboardingScreen | — |
| EmailEntryScreen | `POST /auth/email/request-otp` (`purpose: login`) |
| SignupScreen | `POST /auth/email/request-otp` (`purpose: signup`, with `profile`) |
| EmailOtpScreen | `POST /auth/email/verify-otp`, `POST /auth/email/resend-otp` |
| AuthInterceptSheet | same three as above, plus `POST /cart/merge` on success |
| ProfileSetupScreen | `PUT /users/me`, `GET /addresses/pincode/:p/serviceability` |
| HomeScreen | `GET /products/collections`, `GET /categories`, `GET /home/banners`, `GET /offers`, `GET /notifications?limit=1` (badge), `GET /cart` (count) |
| SearchScreen | `GET /search/recent`, `GET /search/trending`, `GET /search/suggestions?q=` |
| SearchResultsScreen | `GET /products?q=…&filters` |
| NotificationsScreen | `GET /notifications`, `POST /notifications/mark-all-read`, `POST /notifications/:id/read` |
| CategoriesScreen | `GET /categories` |
| SubCategoryScreen | `GET /products?category=&subcategory=&filters` |
| ProductListingScreen | `GET /products?…` |
| ProductDetailScreen | `GET /products/:id`, `GET /products/:id/related`, `GET /products/:id/rating-breakdown`, `GET /products/:id/reviews?limit=2`, `POST /wishlist`, `POST /cart/items` |
| ImageGalleryScreen | — (uses product.images) |
| WriteReviewScreen | `POST /uploads/presign` × N, `POST /products/:id/reviews` |
| AddToCartSheet | `POST /cart/items` |
| FilterSheet | `GET /products?…` (re-fetch with facets) |
| CartScreen | `GET /cart`, `PATCH /cart/items/:id`, `DELETE /cart/items/:id` |
| CouponScreen | `GET /coupons/available`, `POST /cart/coupon`, `DELETE /cart/coupon` |
| AddressSelectScreen | `GET /addresses` |
| AddAddressScreen | `POST /addresses`, `PUT /addresses/:id`, `GET /addresses/reverse-geocode` |
| PaymentScreen | `POST /checkout/quote`, `POST /orders` |
| ProcessingScreen | `POST /payments/verify` |
| ConfirmationScreen | `GET /orders/:id` (already returned from `POST /orders`) |
| CodConfirmScreen | `POST /payments/cod-confirm` |
| OrdersScreen | `GET /orders?status=` |
| OrderDetailScreen | `GET /orders/:id`, `POST /orders/:id/cancel` |
| OrderTrackingScreen | `GET /orders/:id/tracking` (polls every 30s while screen open) |
| ReturnScreen | `POST /uploads/presign` × N, `POST /orders/:id/returns` |
| CancelOrderModal | `POST /orders/:id/cancel` |
| ProfileScreen | `GET /users/me` |
| EditProfileScreen | `PATCH /users/me`, `POST /users/me/avatar`, `POST /users/me/change-phone` |
| AddressesScreen | `GET /addresses`, `DELETE /addresses/:id`, `POST /addresses/:id/set-default` |
| WishlistScreen | `GET /wishlist`, `DELETE /wishlist/:id`, `POST /wishlist/move-all-to-cart` |
| HelpScreen | `GET /faqs`, `GET /support/channels`, `POST /support/tickets` |
| AboutScreen | `GET /config` |
| BulkOrderScreen | `POST /bulk-inquiries` |
| OffersScreen | `GET /offers`, `GET /coupons/available`, `GET /products?collection=combos` |
| NoInternetScreen / ErrorScreen | — (client-side) |
| RateAppModal | `POST /support/tickets` (with category=`feedback`) |

---

## Suggested DB indexes

- `users.phone` unique
- `products.slug` unique, `products.categoryId+subcategoryId+isActive+stock>0`
- `products` text index on `name + brand + tags` (for search)
- `cart_items.userId+productId+variantId` unique
- `orders.userId+placedAt desc`, `orders.orderNumber` unique
- `coupons.code` unique, partial where `expiresAt > now()`
- `notifications.userId+createdAt desc` partial where `read = false`
- `wishlist.userId+productId` unique

---

## Suggested Mongo / Postgres collections

`users`, `addresses`, `categories`, `products`, `product_variants`, `cart_items`, `coupons`, `coupon_usages`, `wishlists`, `orders`, `order_items`, `order_timeline`, `payments`, `refunds`, `returns`, `return_items`, `reviews`, `notifications`, `push_tokens`, `bulk_inquiries`, `support_tickets`, `support_messages`, `faqs`, `banners`, `app_config`, `audit_logs`.

---

*Document version: 1.0 · Last updated for Carnet Flutter app v1.0.0+1*
