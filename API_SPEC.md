# Carnet MMM Panel — Backend API Specification

> Comprehensive backend API contract derived from a deep analysis of every page, component, type definition, and form in the admin panel. This document is the **single source of truth** for the backend team.

- **Project:** Carnet MMM Panel
- **Frontend:** Next.js 15 (App Router) + TypeScript
- **Total endpoints:** ~110 endpoints across 22 modules
- **Auth model:** Session/JWT with role-based access (Super Admin, Admin, Delivery Agent)
- **Date format (display):** `DD MMM YYYY` (e.g. `17 May 2026`)
- **Date format (API):** ISO 8601 (`2026-05-17T10:30:00Z`)
- **Currency:** ₹ (INR), integer paise OR integer rupees (decide one) — recommended: store as rupees integer (₹85 = 85)
- **Phone format:** `+91 98765 43210` (E.164 with India country code)

---

## Table of Contents

1. [Conventions](#1-conventions)
2. [Shared Types & Enums](#2-shared-types--enums)
3. [Authentication](#3-authentication)
4. [Dashboard](#4-dashboard)
5. [Orders](#5-orders)
6. [Products](#6-products)
7. [Categories](#7-categories)
8. [Inventory](#8-inventory)
9. [Customers](#9-customers)
10. [Analytics](#10-analytics)
11. [Coupons](#11-coupons)
12. [Payments](#12-payments)
13. [COD Management](#13-cod-management)
14. [Reviews](#14-reviews)
15. [Inbox / Messaging](#15-inbox--messaging)
16. [Push Notifications](#16-push-notifications)
17. [Banners](#17-banners)
18. [Delivery Tracking](#18-delivery-tracking)
19. [Returns & Refunds](#19-returns--refunds)
20. [Delivery Zones](#20-delivery-zones)
21. [Admin Users](#21-admin-users)
22. [Store Settings](#22-store-settings)
23. [File Uploads](#23-file-uploads)
24. [Imports / Exports](#24-imports--exports)
25. [Real-time / Polling](#25-real-time--polling)
26. [Error Codes](#26-error-codes)
27. [Endpoint Quick Reference](#27-endpoint-quick-reference)

---

## 1. Conventions

### Base URL
```
Production:  https://api.carnetstore.in/v1
Staging:     https://api-staging.carnetstore.in/v1
Local:       http://localhost:8080/v1
```

### Authentication Header
```
Authorization: Bearer <jwt_token>
```

### Standard Response Envelope (Success)
```json
{
  "success": true,
  "data": { ... },
  "meta": { "page": 1, "limit": 20, "total": 348 }
}
```

### Standard Response Envelope (Error)
```json
{
  "success": false,
  "error": {
    "code": "VALIDATION_ERROR",
    "message": "Invalid email format",
    "fields": { "email": "Must be a valid email" }
  }
}
```

### Pagination Query Params
All list endpoints support:
- `page` (default `1`)
- `limit` (default `20`, max `100`)
- `sort` (e.g. `-date`, `name`, `-totalSpent`)

### Date / Currency
- Send dates as ISO 8601 strings.
- Send currency as integer rupees (e.g. `salePrice: 85` means ₹85).

---

## 2. Shared Types & Enums

### Enums

```typescript
type OrderStatus =
  | "Placed"
  | "Confirmed"
  | "Packed"
  | "Dispatched"
  | "Out for Delivery"
  | "Delivered"
  | "Cancelled"
  | "Return Requested";

type PaymentMethod = "UPI" | "Card" | "COD" | "Wallet";

type PaymentStatus = "Captured" | "Pending" | "Failed" | "Refunded";

type ProductStatus = "Active" | "Draft" | "Out of Stock";

type CustomerStatus = "Active" | "Blocked";

type DiscountType = "percentage" | "flat";

type CouponScope = "all" | "categories" | "products";

type NotificationTarget = "all" | "city" | "inactive" | "single";

type ReviewStatus = "Pending" | "Approved" | "Rejected" | "Flagged";

type ConversationStatus = "Open" | "Resolved" | "Bulk Inquiry";

type AdminRole = "Super Admin" | "Admin" | "Delivery Agent";

type CodCollectionStatus = "Pending" | "Collected" | "Failed";

type ReturnStatus = "Pending" | "Approved" | "Rejected" | "Refund Initiated" | "Completed";

type BannerPosition = "Home Hero" | "Category" | "Offers";
```

### Common DTO

```typescript
interface PaginatedResponse<T> {
  data: T[];
  meta: {
    page: number;
    limit: number;
    total: number;
    totalPages: number;
  };
}
```

---

## 3. Authentication

**Frontend page:** [app/(auth)/login/page.tsx](app/(auth)/login/page.tsx)

### 3.1 Login (Email + Password)
**`POST /auth/login`**

Request:
```json
{
  "email": "admin@carnet.com",
  "password": "Carnet@123",
  "rememberMe": true
}
```

Response 200:
```json
{
  "success": true,
  "data": {
    "token": "eyJhbGciOiJIUzI1NiIsInR5...",
    "refreshToken": "rfsh_...",
    "expiresIn": 86400,
    "admin": {
      "id": "AU001",
      "name": "Murtuza Valikarimwala",
      "email": "murtuza@carnetstore.in",
      "initials": "MV",
      "role": "Super Admin",
      "permissions": ["*"]
    }
  }
}
```

Errors: `INVALID_CREDENTIALS`, `ACCOUNT_DISABLED`, `RATE_LIMITED`

### 3.2 Login with OTP (Future)
**`POST /auth/login/otp/request`** → sends OTP to phone
**`POST /auth/login/otp/verify`** → verifies and returns token

Request (request):
```json
{ "phone": "+91 98765 43210" }
```

Request (verify):
```json
{ "phone": "+91 98765 43210", "otp": "123456" }
```

### 3.3 Forgot Password
**`POST /auth/forgot-password`**

Request:
```json
{ "email": "admin@carnet.com" }
```

Response 200: `{ "success": true, "data": { "resetTokenSent": true } }`

### 3.4 Reset Password
**`POST /auth/reset-password`**

Request:
```json
{ "token": "reset_token_xxx", "newPassword": "NewPass@456" }
```

### 3.5 Refresh Token
**`POST /auth/refresh`**

Request: `{ "refreshToken": "rfsh_..." }`
Response: `{ "token": "...", "expiresIn": 86400 }`

### 3.6 Logout
**`POST /auth/logout`** — invalidates the current session.

### 3.7 Get Current User
**`GET /auth/me`** → returns the authenticated admin profile (used to hydrate the user chip in the sidebar).

---

## 4. Dashboard

**Frontend page:** [app/(admin)/dashboard/page.tsx](app/(admin)/dashboard/page.tsx)

### 4.1 KPI Stats
**`GET /dashboard/stats`**

Response:
```json
{
  "data": {
    "todayOrders": 34,
    "todayRevenue": 8240,
    "pendingDeliveries": 7,
    "lowStockAlerts": 3,
    "trends": {
      "orders": "+12% vs yesterday",
      "revenue": "+₹1,200 vs yesterday",
      "deliveries": "Needs attention"
    }
  }
}
```

### 4.2 Revenue Chart
**`GET /dashboard/revenue-chart?period=7D|30D|90D`**

Response:
```json
{
  "data": [
    { "date": "11 May", "revenue": 5300 },
    { "date": "12 May", "revenue": 5800 },
    { "date": "13 May", "revenue": 5100 }
  ]
}
```

### 4.3 Orders by Category (Donut)
**`GET /dashboard/category-orders`**

Response:
```json
{
  "data": [
    { "name": "School Stationery", "value": 142, "revenue": 45820, "color": "#E8A020" },
    { "name": "Office Supplies", "value": 76, "revenue": 12680, "color": "#1C2951" }
  ],
  "totalOrders": 348
}
```

### 4.4 Recent Orders
**`GET /dashboard/recent-orders?limit=8`** → returns `Order[]` (see [Orders](#5-orders))

### 4.5 Top Selling Products (week)
**`GET /dashboard/top-products?limit=6`**

Response:
```json
{
  "data": [
    { "rank": 1, "name": "Classmate Spiral Notebook A5", "unitsSold": 142, "revenue": 11360, "imageUrl": "..." }
  ]
}
```

---

## 5. Orders

**Frontend pages:**
- [app/(admin)/orders/page.tsx](app/(admin)/orders/page.tsx)
- [app/(admin)/orders/[id]/page.tsx](app/(admin)/orders/[id]/page.tsx)

### 5.1 Type — `Order`
```typescript
interface Order {
  id: string;                  // "CN-028491"
  customer: string;
  customerPhone: string;       // "+91 98765 43210"
  customerEmail: string;
  city: string;                // "Godhra"
  address: string;             // full address line
  items: OrderItem[];
  itemCount: number;
  total: number;               // in rupees
  deliveryCharge: number;
  discount: number;
  paymentMethod: PaymentMethod;
  razorpayId?: string;         // "pay_OiD3bG2kNP"
  status: OrderStatus;
  date: string;                // ISO 8601
  awb?: string;                // "SR8290183928"
  agent?: string;              // delivery agent name
  zone: string;                // "Zone A"
  timeline: TimelineEvent[];
  internalNote?: string;
}

interface OrderItem {
  productId: string;
  name: string;
  variant?: string;
  qty: number;
  unitPrice: number;
  total: number;
  imageUrl: string;
}

interface TimelineEvent {
  action: string;              // "Order placed by customer"
  timestamp: string;           // "17 May 2026, 10:30 AM"
  by: string;                  // "System" | admin name
}
```

### 5.2 List Orders
**`GET /orders`**

Query params:
| Param | Type | Example |
|---|---|---|
| `status` | `OrderStatus \| "All"` | `Placed` |
| `search` | `string` | order id / customer / city |
| `dateFrom` | ISO date | `2026-05-01` |
| `dateTo` | ISO date | `2026-05-17` |
| `paymentMethod` | `PaymentMethod` | `COD` |
| `city` | `string` | `Godhra` |
| `page`, `limit`, `sort` | | `sort=-date` |

Response: `PaginatedResponse<Order>`

### 5.3 Order Counts by Status (Tab Badges)
**`GET /orders/counts`**

Response:
```json
{
  "data": {
    "All": 348, "Placed": 7, "Confirmed": 12, "Packed": 18,
    "Dispatched": 24, "Out for Delivery": 9, "Delivered": 268,
    "Cancelled": 6, "Return Requested": 4
  }
}
```

### 5.4 Get Order by ID
**`GET /orders/:id`** → returns full `Order` with timeline.

### 5.5 Update Order Status
**`PATCH /orders/:id/status`**

Request:
```json
{
  "status": "Dispatched",
  "awb": "SR8290183928",
  "agent": "Arif Shaikh",
  "note": "Picked up by Shiprocket"
}
```

Response: updated `Order` (with new timeline event appended).

### 5.6 Update Internal Note
**`PATCH /orders/:id/internal-note`**

Request: `{ "internalNote": "Customer requested gift wrap" }`

### 5.7 Cancel Order
**`POST /orders/:id/cancel`**

Request: `{ "reason": "Customer request", "refund": true }`

### 5.8 Export Orders
**`POST /orders/export`**

Request: same filters as list. Returns CSV file stream or `{ downloadUrl }`.

---

## 6. Products

**Frontend pages:**
- [app/(admin)/products/page.tsx](app/(admin)/products/page.tsx)
- [app/(admin)/products/[id]/page.tsx](app/(admin)/products/[id]/page.tsx) (Add / Edit)

### 6.1 Type — `Product`
```typescript
interface Product {
  id: string;                   // "P001"
  name: string;
  brand: string;
  sku: string;                  // "CLS-NB-A5-001"
  category: string;
  subcategory: string;
  description: string;
  mrp: number;
  salePrice: number;
  stock: number;
  lowStockThreshold: number;
  status: ProductStatus;
  featured: boolean;
  bestSeller: boolean;
  newArrival: boolean;
  imageUrl: string;
  tags: string[];
  slug: string;
  kind: "book" | "pen" | "paper" | "art" | "other" | null;  // which choices the form suggests
  optionGroups: OptionGroup[];  // what it comes in; max 8 groups of 60 values
  textFields: TextField[];      // what the customer writes; max 5
  hasChoices: boolean;          // some group has more than one value
  variants: ProductVariant[];   // max 250
  lastRestocked: string;        // ISO date
}

interface OptionGroup {
  key: string;                  // "size", "lines", "pages", "color", "pack", "point", "shades", or "own_1", "own_2"… for the shop's own
  label: string;                // "Size"
  style?: "buttons" | "colors" | "list" | "photos" | null;  // how the customer picks; null = what suits it
  note?: string;                // explanation for the customer, max 120
  values: { value: string; hex?: string | null; images?: string[] }[];  // hex for colours; pictures (max 8) for colours and designs
}

interface TextField {
  key: string;                  // "own_2"
  label: string;                // "Name to print"
  note?: string;
  required: boolean;
  max: number;                  // letters, 1 to 100
}

// `GET /products/own-choices` lists every choice the shop made up before, with all
// values it was used with, so the form can offer it again:
// { label, style: OptionGroup["style"] | "text", note, values, required?, max?, kinds }[]
// `kinds` are the kinds of product (book, pen…) it was used for.

interface ProductVariant {
  id?: string;                  // send back when saving, or it becomes a new variant
  type: string;                 // "option" = one combination of the choices
  options?: Record<string, string>;  // { size: "A4", color: "Red" }: one value of every group
  value: string;                // its name, worked out by the server: "A4 · Red"
  priceOffset: number;
  mrp?: number | null;          // its own MRP; null = the product's
  salePrice?: number | null;    // its own price; null = the product's
  stock: number;
  sku?: string | null;
  colorHex?: string | null;     // older type "color" only; now on the group's value
  images?: string[];            // older type "color" only; now on the group's value
}
// A group with one value is a fact ("Single line"); with more, a choice. Leave out
// the combinations that are not sold. The product's `stock` (the sum), `mrp` and
// `salePrice` (the cheapest) and `images` (the first colour's) are worked out by the
// server and ignored when sent. Older products with type "color" variants still work.
// Inventory: `PATCH /inventory/:id/stock` and `/adjust` need `variantId` for a product
// with choices; its row lists them in `choices`.
```

### 6.2 List Products
**`GET /products`**

Query:
| Param | Values |
|---|---|
| `category` | `All` \| `School Stationery` \| `Office Supplies` \| `Paper Products` \| `Art & Craft` |
| `status` | `All` \| `Active` \| `Draft` \| `Out of Stock` |
| `search` | name / brand / sku |
| `featured` | `true` / `false` |
| `lowStock` | `true` (filters to `stock <= lowStockThreshold`) |
| `page`, `limit`, `sort` | |

Response: `PaginatedResponse<Product>`

### 6.3 Get Product
**`GET /products/:id`**

### 6.4 Create Product
**`POST /products`**

Request body (JSON):
```json
{
  "name": "Classmate Spiral Notebook A5",
  "brand": "Classmate",
  "sku": "CLS-NB-A5-001",
  "category": "School Stationery",
  "subcategory": "Notebooks",
  "description": "Premium spiral-bound A5 notebook.",
  "mrp": 120,
  "salePrice": 85,
  "stock": 240,
  "lowStockThreshold": 20,
  "status": "Active",
  "featured": true,
  "bestSeller": true,
  "newArrival": false,
  "imageUrl": "https://cdn.carnet.in/products/notebook.jpg",
  "tags": ["notebook", "spiral", "a5"],
  "slug": "classmate-spiral-notebook-a5",
  "variants": [
    { "type": "pack", "value": "Pack of 6", "priceOffset": 0, "stock": 240 }
  ]
}
```

### 6.5 Update Product
**`PATCH /products/:id`** — accepts any partial `Product` fields.

### 6.6 Delete Product
**`DELETE /products/:id`**

### 6.7 Bulk Toggle Status / Featured
**`PATCH /products/bulk`**

Request:
```json
{ "ids": ["P001","P002"], "patch": { "featured": true } }
```

### 6.8 Low Stock Products
**`GET /products/low-stock`** → `Product[]`

---

## 7. Categories

**Frontend page:** [app/(admin)/categories/page.tsx](app/(admin)/categories/page.tsx) + Modal [components/features/categories/category-modal.tsx](components/features/categories/category-modal.tsx)

### 7.1 Type — `Category`
```typescript
interface Category {
  id: string;                   // "CAT001"
  name: string;
  icon: string;                 // emoji "📚" or URL
  slug: string;
  productCount: number;
  active: boolean;
  sortOrder: number;
  subcategories: Subcategory[];
}

interface Subcategory {
  id: string;                   // "SUB001"
  name: string;
  slug: string;
  productCount: number;
  active: boolean;
  sortOrder: number;
}
```

### 7.2 List Categories (with subcategories)
**`GET /categories`** → `Category[]`

### 7.3 Create Category
**`POST /categories`**

Request:
```json
{ "name": "School Stationery", "icon": "📚", "slug": "school-stationery", "active": true, "sortOrder": 1 }
```

### 7.4 Update Category
**`PATCH /categories/:id`**

### 7.5 Delete Category
**`DELETE /categories/:id`** — must cascade or block if products exist.

### 7.6 Toggle Category Active
**`PATCH /categories/:id/toggle`**

Request: `{ "active": false }`

### 7.7 Reorder Categories (drag & drop)
**`PATCH /categories/reorder`**

Request: `{ "order": ["CAT001","CAT003","CAT002"] }`

### 7.8 Add Subcategory
**`POST /categories/:categoryId/subcategories`**

Request:
```json
{ "name": "Notebooks", "slug": "notebooks", "active": true, "sortOrder": 1 }
```

### 7.9 Update Subcategory
**`PATCH /categories/:categoryId/subcategories/:id`**

### 7.10 Delete Subcategory
**`DELETE /categories/:categoryId/subcategories/:id`**

### 7.11 Toggle Subcategory Active
**`PATCH /categories/:categoryId/subcategories/:id/toggle`**

Request: `{ "active": false }`

### 7.12 Import Categories
**`POST /categories/import`** (multipart `file=csv`)

---

## 8. Inventory

**Frontend page:** [app/(admin)/inventory/page.tsx](app/(admin)/inventory/page.tsx)

### 8.1 List Inventory
**`GET /inventory`**

Query:
| Param | Values |
|---|---|
| `tab` | `All` \| `Low Stock` \| `Out of Stock` \| `Best Sellers` |
| `search`, `page`, `limit` | |

Response: `PaginatedResponse<Product>` plus stock metrics.

### 8.2 Inventory Summary
**`GET /inventory/summary`**

Response:
```json
{
  "data": {
    "totalProducts": 348,
    "totalStockValue": 2840000,
    "lowStockCount": 14,
    "outOfStockCount": 6
  }
}
```

### 8.3 Update Stock
**`PATCH /inventory/:productId/stock`**

Request: `{ "stock": 240, "reason": "Restock from supplier" }`
Response: updated `Product`.

### 8.4 Adjust Stock (+/-)
**`PATCH /inventory/:productId/adjust`**

Request: `{ "delta": +10, "reason": "Manual count correction" }`

### 8.5 Restock Alert (mark for restock)
**`POST /inventory/:productId/restock-request`**

Request: `{ "requestedQty": 100, "note": "Urgent" }`

### 8.6 Import / Export Inventory
- **`POST /inventory/import`** (CSV)
- **`POST /inventory/export`** → CSV download

---

## 9. Customers

**Frontend page:** [app/(admin)/customers/page.tsx](app/(admin)/customers/page.tsx)

### 9.1 Type — `Customer`
```typescript
interface Customer {
  id: string;                   // "C001"
  name: string;
  avatarInitials: string;       // "SH"
  phone: string;
  email: string;
  city: string;
  totalOrders: number;
  totalSpent: number;
  joinDate: string;             // ISO date
  lastOrderDate: string;        // ISO date
  status: CustomerStatus;
}
```

### 9.2 List Customers
**`GET /customers`**

Query:
| Param | Values |
|---|---|
| `city` | `All` \| `Godhra` \| `Vadodara` \| `Ahmedabad` \| `Anand` \| `Halol` \| `Lunawada` \| `Kalol` |
| `status` | `All` \| `Active` \| `Blocked` |
| `search` | name / phone / email / city |
| `page`, `limit`, `sort` | |

Response: `PaginatedResponse<Customer>`

### 9.3 Customer Summary KPIs
**`GET /customers/summary`**

Response:
```json
{
  "data": {
    "totalCustomers": 1284,
    "newThisMonth": 47,
    "returningRate": 68,
    "trends": { "total": "+47 this month", "new": "+12 vs April", "returning": "+3%" }
  }
}
```

### 9.4 Customer Detail (profile drawer)
**`GET /customers/:id`** → returns `Customer` + `orders: Order[]` + `addresses[]`.

### 9.5 Block / Unblock Customer
**`PATCH /customers/:id/status`**

Request: `{ "status": "Blocked", "reason": "Multiple refund abuse" }`

### 9.6 Export Customers
**`POST /customers/export`** → CSV download.

---

## 10. Analytics

**Frontend page:** [app/(admin)/analytics/page.tsx](app/(admin)/analytics/page.tsx)

### 10.1 Analytics KPIs
**`GET /analytics/kpis?period=7D|30D|90D&compare=true`**

Response:
```json
{
  "data": {
    "totalRevenue": 124800,
    "totalOrders": 348,
    "avgOrderValue": 358,
    "returningCustomers": 68,
    "trends": {
      "revenue": "+18%",
      "orders": "+22%",
      "aov": "+5%",
      "returning": "+3%"
    }
  }
}
```

### 10.2 Daily Revenue (with comparison)
**`GET /analytics/daily-revenue?period=7D&compare=true`**

Response:
```json
{
  "data": [
    { "date": "01 May", "current": 3200, "previous": 2800 },
    { "date": "03 May", "current": 4100, "previous": 3500 }
  ]
}
```

### 10.3 Revenue by Category
**`GET /analytics/category-revenue?period=30D`**

Response: `[{ "name": "School Stationery", "revenue": 45820 }, ...]`

### 10.4 Top Products
**`GET /analytics/top-products?period=30D&limit=10`**

Response:
```json
{
  "data": [
    { "rank": 1, "name": "Classmate Spiral Notebook A5", "units": 184, "revenue": 15640, "growth": "+23%" }
  ]
}
```

### 10.5 Prepaid vs COD
**`GET /analytics/prepaid-vs-cod?months=6`**

Response: `[{ "month": "May", "prepaid": 54600, "cod": 24200 }, ...]`

### 10.6 Customer Acquisition
**`GET /analytics/customer-acquisition?period=30D`**

Response: `[{ "date": "01 May", "newCustomers": 4 }, ...]`

### 10.7 New vs Returning Split
**`GET /analytics/new-vs-returning?period=30D`**

Response:
```json
{ "data": [
  { "name": "Returning", "value": 68, "revenue": 84864 },
  { "name": "New", "value": 32, "revenue": 39936 }
]}
```

### 10.8 Export Analytics
- **`POST /analytics/export`** → CSV
- **`POST /analytics/pdf`** → PDF download

Request body for both: `{ "period": "30D", "dateFrom": "2026-05-01", "dateTo": "2026-05-17", "compare": true }`

---

## 11. Coupons

**Frontend page:** [app/(admin)/coupons/page.tsx](app/(admin)/coupons/page.tsx) + Modal [components/features/coupons/coupon-modal.tsx](components/features/coupons/coupon-modal.tsx)

### 11.1 Type — `Coupon`
```typescript
interface Coupon {
  id: string;                   // "CPN001"
  code: string;                 // "BACK2SCHOOL"
  discountType: DiscountType;   // "percentage" | "flat"
  discountValue: number;        // 30 (%) or 50 (₹)
  minOrderValue: number;
  maxDiscount?: number;         // cap for % coupons
  usageLimit: number;
  usageCount: number;
  expiry: string;               // ISO date
  active: boolean;
  scope: CouponScope;           // "all" | "categories" | "products"
  categories?: string[];        // when scope = categories
  products?: string[];          // when scope = products
}
```

### 11.2 List Coupons
**`GET /coupons?tab=All|Active|Paused|Expired`**

### 11.3 Coupon Counts (tab badges)
**`GET /coupons/counts`** → `{ All, Active, Paused, Expired }`

### 11.4 Create Coupon
**`POST /coupons`**

Request:
```json
{
  "code": "BACK2SCHOOL",
  "discountType": "percentage",
  "discountValue": 30,
  "minOrderValue": 500,
  "maxDiscount": 200,
  "usageLimit": 100,
  "expiry": "2026-05-31",
  "active": true,
  "scope": "categories",
  "categories": ["School Stationery"]
}
```

### 11.5 Update Coupon
**`PATCH /coupons/:id`**

### 11.6 Delete Coupon
**`DELETE /coupons/:id`**

### 11.7 Toggle Active
**`PATCH /coupons/:id/toggle`** — body `{ "active": false }`

### 11.8 Duplicate Coupon
**`POST /coupons/:id/duplicate`**

### 11.9 Coupon Analytics
**`GET /coupons/:id/analytics`**

Response:
```json
{
  "data": {
    "usageCount": 47,
    "usageLimit": 100,
    "revenue": 24800,
    "avgOrderValue": 528,
    "topProducts": [...]
  }
}
```

### 11.10 Validate Coupon Code (uniqueness check)
**`GET /coupons/validate?code=BACK2SCHOOL`** → `{ "available": true }`

---

## 12. Payments

**Frontend page:** [app/(admin)/payments/page.tsx](app/(admin)/payments/page.tsx)

### 12.1 Type — `Payment`
```typescript
interface Payment {
  id: string;                   // transaction id
  orderId: string;              // "CN-028491"
  customer: string;
  amount: number;
  method: PaymentMethod;
  gatewayId?: string;           // "pay_OiD3bG2kNP"
  status: PaymentStatus;
  date: string;                 // ISO
}
```

### 12.2 List Payments
**`GET /payments`**

Query:
| Param | Values |
|---|---|
| `method` | `All` \| `UPI` \| `Card` \| `COD` \| `Wallet` |
| `status` | `All` \| `Captured` \| `Pending` \| `Failed` \| `Refunded` |
| `dateFrom`, `dateTo` | ISO |
| `page`, `limit` | |

### 12.3 Payment Summary
**`GET /payments/summary?period=30D`**

Response:
```json
{
  "data": {
    "totalRevenue": 124800,
    "thisMonth": 87100,
    "codPending": 12300,
    "refunds": 4800,
    "trends": { "revenue": "+18%", "thisMonth": "+₹6,100 vs April" }
  }
}
```

### 12.4 Payment Method Breakdown (donut)
**`GET /payments/method-breakdown?period=30D`**

Response:
```json
{ "data": [
  { "name": "UPI", "value": 48, "amount": 59904, "color": "#1C2951" },
  { "name": "Card", "value": 22, "amount": 27456, "color": "#E8A020" },
  { "name": "COD", "value": 26, "amount": 32448, "color": "#9298A8" },
  { "name": "Wallet", "value": 4, "amount": 4992, "color": "#2D9B4E" }
]}
```

### 12.5 Issue Refund
**`POST /payments/:id/refund`**

Request: `{ "amount": 330, "reason": "Customer cancelled" }`

### 12.6 Export Payments
**`POST /payments/export`** → CSV

---

## 13. COD Management

**Frontend page:** [app/(admin)/cod/page.tsx](app/(admin)/cod/page.tsx)

### 13.1 Type — `CodOrder`
```typescript
interface CodOrder {
  orderId: string;
  customer: string;
  address: string;
  amount: number;
  agent: string;
  collectionStatus: CodCollectionStatus; // "Pending" | "Collected" | "Failed"
  collected: number | null;
  date: string;
}
```

### 13.2 List COD Orders
**`GET /cod/orders`**

Query: `agent`, `zone`, `status` (`All|Pending|Collected|Failed`), `date`

### 13.3 COD Summary
**`GET /cod/summary?date=2026-05-17`**

Response:
```json
{
  "data": {
    "codOrdersToday": 10,
    "cashCollectedToday": 2880,
    "pendingCollection": 1230,
    "conversionRate": 75,
    "thisMonth": 38688
  }
}
```

### 13.4 Confirm Collection
**`PATCH /cod/:orderId/confirm-collection`**

Request:
```json
{ "amount": 720, "confirmedBy": "AU001", "note": "" }
```

### 13.5 Retry Failed Collection
**`PATCH /cod/:orderId/retry`**

### 13.6 Reconcile Cash (end of day)
**`POST /cod/reconcile`**

Request:
```json
{ "date": "2026-05-17", "agentId": "AU003", "physicalAmount": 2880 }
```

Response: `{ "matched": true, "variance": 0 }`

### 13.7 Export COD Report
**`POST /cod/export`** → CSV

---

## 14. Reviews

**Frontend page:** [app/(admin)/reviews/page.tsx](app/(admin)/reviews/page.tsx)

### 14.1 Type — `Review`
```typescript
interface Review {
  id: string;
  productName: string;
  productImage: string;
  customerName: string;
  verifiedPurchase: boolean;
  rating: number;              // 1..5
  comment: string;
  date: string;                // ISO
  status: ReviewStatus;
  orderId: string;
}
```

### 14.2 List Reviews
**`GET /reviews`**

Query:
| Param | Values |
|---|---|
| `status` | `All` \| `Pending` \| `Approved` \| `Rejected` \| `Flagged` |
| `rating` | `All` \| `1`..`5` |
| `productId` | filter to product |
| `page`, `limit` | |

### 14.3 Reviews Summary
**`GET /reviews/summary`**

Response:
```json
{
  "data": {
    "avgRating": 4.6,
    "totalReviews": 842,
    "pendingCount": 14,
    "lowRatingCount": 8,
    "starBreakdown": { "5": 612, "4": 184, "3": 28, "2": 12, "1": 6 }
  }
}
```

### 14.4 Approve / Reject / Flag
- **`PATCH /reviews/:id/approve`**
- **`PATCH /reviews/:id/reject`** — body `{ "reason": "Spam" }`
- **`PATCH /reviews/:id/flag`** — body `{ "reason": "Inappropriate language" }`

### 14.5 Delete Review
**`DELETE /reviews/:id`**

### 14.6 Reply to Review
**`POST /reviews/:id/reply`**

Request: `{ "text": "Thank you for your feedback!" }`

---

## 15. Inbox / Messaging

**Frontend page:** [app/(admin)/inbox/page.tsx](app/(admin)/inbox/page.tsx)

### 15.1 Types
```typescript
interface Conversation {
  id: string;
  customer: string;
  customerPhone: string;
  avatarInitials: string;
  lastMessage: string;
  lastTime: string;            // "2 min ago" — backend should send ISO and frontend formats
  unreadCount: number;
  status: ConversationStatus;  // "Open" | "Resolved" | "Bulk Inquiry"
  messages: Message[];
}

interface Message {
  id: string;
  from: "customer" | "admin";
  text: string;
  timestamp: string;           // ISO
  attachments?: { url: string; type: "image" | "file" }[];
}
```

### 15.2 List Conversations
**`GET /inbox/conversations?tab=All|Open|Bulk|Resolved&search=&limit=50`**

### 15.3 Get Conversation
**`GET /inbox/conversations/:id`** → full conversation with all messages.

### 15.4 Send Reply
**`POST /inbox/conversations/:id/messages`**

Request:
```json
{ "text": "Hi, your order is dispatched.", "attachments": [] }
```

Response: created `Message`.

### 15.5 Mark Resolved / Reopen
**`PATCH /inbox/conversations/:id/status`** — body `{ "status": "Resolved" }`

### 15.6 Mark as Read
**`PATCH /inbox/conversations/:id/read`**

### 15.7 Unread Badge Count (sidebar)
**`GET /inbox/unread-count`** → `{ "unreadCount": 5 }`

### 15.8 Bulk Inquiry — Generate Quote
**`POST /inbox/conversations/:id/quote`**

Request:
```json
{
  "items": [
    { "productId": "P001", "qty": 100, "negotiatedPrice": 75 }
  ],
  "validUntil": "2026-05-31",
  "notes": "Bulk order discount applied"
}
```

### 15.9 Quick Replies (templates)
**`GET /inbox/quick-replies`** → `[{ id, label, text }]`
**`POST /inbox/quick-replies`** to add new.

---

## 16. Push Notifications

**Frontend page:** [app/(admin)/notifications/page.tsx](app/(admin)/notifications/page.tsx)

### 16.1 Type — `PushNotification`
```typescript
interface PushNotification {
  id: string;
  title: string;
  body: string;
  imageUrl?: string;
  deepLink?: string;
  target: NotificationTarget;       // "all" | "city" | "inactive" | "single"
  targetLabel: string;              // "All Users (1,284)"
  targetCities?: string[];
  targetPhone?: string;
  sentAt: string;                   // ISO
  scheduledAt?: string;             // ISO if scheduled
  deliveredCount: number;
  openCount: number;
  totalRecipients: number;
}
```

### 16.2 Send / Schedule Notification
**`POST /notifications/send`**

Request:
```json
{
  "title": "🎒 Back to School Sale — 30% off!",
  "body": "Stock up on all your stationery before classes restart.",
  "imageUrl": "https://cdn.carnet.in/banners/back2school.jpg",
  "deepLink": "/offers/back-to-school",
  "target": "city",
  "targetCities": ["Godhra", "Halol"],
  "targetPhone": null,
  "sendNow": true,
  "scheduledAt": null
}
```

Response: created `PushNotification` with initial counts.

### 16.3 List Notification History
**`GET /notifications/history?limit=50&page=1`** → `PaginatedResponse<PushNotification>`

### 16.4 Get Notification Stats
**`GET /notifications/:id`** → full record with live delivered/open counts.

### 16.5 Cancel Scheduled Notification
**`DELETE /notifications/:id`** (only if scheduled and not sent yet)

### 16.6 Audience Counts (for target preview)
**`GET /notifications/audience-count?target=city&cities=Godhra,Halol`**

Response: `{ "count": 412 }`

---

## 17. Banners

**Frontend page:** [app/(admin)/banners/page.tsx](app/(admin)/banners/page.tsx)

### 17.1 Type — `Banner`
```typescript
interface Banner {
  id: string;
  title: string;
  imageUrl: string;
  position: BannerPosition;     // "Home Hero" | "Category" | "Offers"
  startDate: string;            // ISO
  endDate: string;              // ISO
  active: boolean;
  sortOrder: number;
  deepLink?: string;
}
```

### 17.2 List Banners
**`GET /banners?position=All|Home Hero|Category|Offers&active=true`**

### 17.3 Create Banner
**`POST /banners`**

Request:
```json
{
  "title": "Back to School Sale",
  "imageUrl": "https://cdn.carnet.in/banners/b1.jpg",
  "position": "Home Hero",
  "startDate": "2026-05-15",
  "endDate": "2026-05-31",
  "active": true,
  "sortOrder": 1,
  "deepLink": "/offers/back-to-school"
}
```

### 17.4 Update Banner
**`PATCH /banners/:id`**

### 17.5 Delete Banner
**`DELETE /banners/:id`**

### 17.6 Toggle Active
**`PATCH /banners/:id/toggle`** → `{ "active": false }`

### 17.7 Reorder Banners
**`PATCH /banners/reorder`** → `{ "order": ["B001","B003","B002"] }`

### 17.8 Colour headers
`layout: "picture" | "header"` and, for a header,
`look: { background, shape, star | null, button | null, picture: "cutout" | "photo" }` (colours as
`#RRGGBB`; `null` star = none, `null` button = automatic). The heading of a header is at most 40
letters. The list says with `showing` which banners are at the top of the app right now.

**`POST /banners/use`** `{ "id": "…" }` or `{ "layout": "header" }` → `{ banner, switchedOff }`:
puts it at the top now and names the campaigns it had to switch off. `banner` is `null` when there
is none of that layout yet.

### 17.9 App look
**`GET | PATCH /app-look`** (banners permission) → `{ productPage: "classic" | "colour", withoutColour }`

**`PATCH /products/backdrops`** `{ items: [{ id, backdrop }] }` sets the colour behind the photo of
many products; one product takes `backdrop` in its own `PATCH` (`null` = automatic).
**`GET /products/:id/photo`** returns the bytes of its photo, so the admin can read its colours.

---

## 18. Delivery Tracking

**Frontend page:** [app/(admin)/delivery/page.tsx](app/(admin)/delivery/page.tsx)

### 18.1 Type — `DeliveryOrder`
```typescript
interface DeliveryOrder {
  orderId: string;
  customer: string;
  address: string;
  zone: string;
  agent: string;
  awb: string;
  status: OrderStatus;          // Packed | Dispatched | Out for Delivery | Delivered
  eta: string;                  // ISO
  lastUpdate: string;           // ISO
}
```

### 18.2 List Delivery Orders
**`GET /delivery/orders`**

Query: `zone`, `agent`, `status`, `date`, `search`

### 18.3 Agent Performance
**`GET /delivery/agents`**

Response:
```json
{
  "data": [
    { "id": "AU003", "name": "Arif Shaikh", "total": 12, "done": 8, "zone": "Zone A" }
  ]
}
```

### 18.4 Sync with Shiprocket
**`POST /delivery/sync-shiprocket`** → triggers backend sync; returns `{ synced: 14, errors: [] }`.

### 18.5 Update Delivery Tracking
**`PATCH /delivery/:orderId/tracking`**

Request:
```json
{ "status": "Out for Delivery", "awb": "SR8290183928", "agent": "Arif Shaikh", "eta": "2026-05-17T18:00:00Z" }
```

### 18.6 Assign Agent
**`PATCH /delivery/:orderId/assign`** → `{ "agentId": "AU003" }`

---

## 19. Returns & Refunds

**Frontend page:** [app/(admin)/returns/page.tsx](app/(admin)/returns/page.tsx)

### 19.1 Type — `ReturnRequest`
```typescript
interface ReturnRequest {
  id: string;                   // "RET-001"
  orderId: string;
  customer: string;
  customerPhone: string;
  items: { productId: string; name: string; qty: number; reason: string }[];
  totalRefundAmount: number;
  reason: string;
  status: ReturnStatus;         // Pending | Approved | Rejected | Refund Initiated | Completed
  requestedAt: string;
  resolvedAt?: string;
  imagesUrls: string[];         // customer-uploaded proof images
}
```

### 19.2 List Returns
**`GET /returns?status=All|Pending|Approved|Rejected|Refund Initiated|Completed`**

### 19.3 Returns Summary
**`GET /returns/summary`**

Response:
```json
{
  "data": {
    "pending": 4,
    "approved": 8,
    "refundInitiated": 5,
    "completed": 28,
    "totalRefundedThisMonth": 12800
  }
}
```

### 19.4 Approve Return
**`PATCH /returns/:id/approve`**

Request: `{ "refundAmount": 330, "refundMethod": "original" }`

### 19.5 Reject Return
**`PATCH /returns/:id/reject`**

Request: `{ "reason": "Outside 7-day window" }`

### 19.6 Initiate Refund
**`POST /returns/:id/refund`**

Request: `{ "amount": 330, "method": "razorpay" | "wallet" | "manual" }`

### 19.7 Mark Refund Completed
**`PATCH /returns/:id/complete`**

---

## 20. Delivery Zones

**Frontend page:** [app/(admin)/zones/page.tsx](app/(admin)/zones/page.tsx)

### 20.1 Type — `Zone`
```typescript
interface Zone {
  id: string;
  letter: string;               // "A", "B", "C", "D"
  name: string;                 // "Zone A"
  coverage: string;             // "Godhra City"
  pincodes: string[];           // ["389001", "389002"]
  deliveryDays: string;         // "Same / Next Day"
  charge: number;               // ₹0, 40, 60, 80
  freeAbove: number | "Always Free";
  active: boolean;
  color: string;                // map color
}
```

### 20.2 List Zones
**`GET /zones`** → `Zone[]`

### 20.3 Create / Update / Delete Zone
- **`POST /zones`**
- **`PATCH /zones/:id`**
- **`DELETE /zones/:id`**

### 20.4 Pincode Lookup
**`GET /zones/lookup?pincode=389001`**

Response:
```json
{
  "data": {
    "serviceable": true,
    "zone": { "id": "A", "name": "Zone A", "coverage": "Godhra City" },
    "charge": 0,
    "deliveryDays": "Same / Next Day"
  }
}
```

### 20.5 Import Pincodes
**`POST /zones/import-pincodes`** (multipart file)

---

## 21. Admin Users

**Frontend page:** [app/(admin)/admin-users/page.tsx](app/(admin)/admin-users/page.tsx)

### 21.1 Type — `AdminUser`
```typescript
interface AdminUser {
  id: string;                   // "AU001"
  name: string;
  initials: string;             // "MV"
  email: string;
  phone?: string;
  role: AdminRole;              // "Super Admin" | "Admin" | "Delivery Agent"
  permissions: string[];        // ["orders:read", "products:write", ...]
  lastActive: string;           // ISO; UI shows "Online now" / "2 hours ago"
  isOnline: boolean;
  active: boolean;
  avatarUrl?: string;
}
```

### 21.2 List Admin Users
**`GET /admin-users`**

### 21.3 Create Admin User
**`POST /admin-users`**

Request:
```json
{
  "name": "Zoya Merchant",
  "email": "zoya@carnetstore.in",
  "phone": "+91 98765 11111",
  "role": "Admin",
  "permissions": ["orders:*", "products:*", "customers:read"]
}
```

Response: created `AdminUser` + invitation auto-sent.

### 21.4 Update Admin User
**`PATCH /admin-users/:id`**

### 21.5 Deactivate / Reactivate
**`PATCH /admin-users/:id/status`** → `{ "active": false }` (Super Admin cannot be deactivated — enforce server-side).

### 21.6 Delete Admin User
**`DELETE /admin-users/:id`** (block if `role: Super Admin`).

### 21.7 Resend Invitation
**`POST /admin-users/:id/resend-invitation`**

### 21.8 Permissions Catalog
**`GET /admin-users/permissions`** → returns list of available permission keys for UI checkbox tree.

---

## 22. Store Settings

**Frontend page:** [app/(admin)/settings/page.tsx](app/(admin)/settings/page.tsx)

Settings UI has 6 tabs: General, Payments, Shipping, Notifications, Tax, Advanced.

### 22.1 Get Settings
**`GET /settings`**

Response:
```json
{
  "data": {
    "general": {
      "storeName": "Carnet MMM",
      "storeEmail": "support@carnetstore.in",
      "storePhone": "+91 98765 00000",
      "storeAddress": "Godhra, Gujarat",
      "currency": "INR",
      "timezone": "Asia/Kolkata",
      "maintenanceMode": false
    },
    "payments": {
      "razorpayEnabled": true,
      "razorpayKeyId": "rzp_test_xxx",
      "codEnabled": true,
      "codMinOrder": 0,
      "codMaxOrder": 5000,
      "walletEnabled": false
    },
    "shipping": {
      "defaultZoneId": "A",
      "freeShippingThreshold": 499,
      "shiprocketEnabled": true,
      "shiprocketToken": "sr_xxx"
    },
    "notifications": {
      "orderConfirmationEmail": true,
      "orderConfirmationSms": true,
      "lowStockAlertEmail": true,
      "fcmServerKey": "AAAA..."
    },
    "tax": {
      "gstEnabled": true,
      "gstNumber": "24XXXXX1234X1ZX",
      "defaultGstRate": 18
    },
    "advanced": {
      "auditLogEnabled": true,
      "apiRateLimit": 100
    }
  }
}
```

### 22.2 Update Settings
**`PATCH /settings`** — accepts a partial of any of the 6 sections.

Request example:
```json
{ "general": { "maintenanceMode": true } }
```

### 22.3 Test Razorpay / Shiprocket / SMTP Credentials
- **`POST /settings/payments/test-razorpay`**
- **`POST /settings/shipping/test-shiprocket`**
- **`POST /settings/notifications/test-smtp`** — opens an SMTP connection and authenticates
  without sending anything. Worth its own button: email OTP is the only way a customer can
  sign in, so broken SMTP means nobody can log in at all.

Returns: `{ "ok": true }` or `{ "ok": false, "error": "..." }`

### 22.4 Payment mode

`settings.payments.mode` is the master switch for which methods checkout offers:

| `mode` | Effect |
|---|---|
| `both` | Customer chooses COD or online. |
| `prepaid_only` | Every order paid online; COD hidden in the app and rejected server-side. |
| `cod_only` | Online hidden; all orders cash on delivery. |

`codEnabled` / `onlineEnabled` are **derived** from `mode` and are not stored — a second
stored boolean is what previously let the admin panel and checkout disagree. The `payments`
section is strictly validated (unknown keys rejected), unlike the other five free-form
sections. Saving it invalidates the resolver cache so a change takes effect within a minute.

---

## 22A. Automation (cron jobs) — Super Admin only

Marketing and housekeeping jobs (`src/jobs/`) driven by `node-cron`. Every endpoint below is
gated by `requireSuperAdmin` at the route layer as well as in the UI: "Run now" can push a
message to every customer at once.

### 22A.1 List jobs
- **`GET /automation/jobs`**

Returns each job's definition joined to its stored config:

```json
{
  "key": "abandoned-cart",
  "title": "Abandoned cart reminder",
  "description": "Reminds customers about a cart left untouched for 4+ hours.",
  "category": "offers",
  "schedule": "0 */4 * * *",
  "defaultSchedule": "0 */4 * * *",
  "enabled": true,
  "params": {},
  "lastRunAt": "2026-09-23T08:00:02.000Z",
  "lastStatus": "ok",
  "lastDurationMs": 412,
  "lastAffected": 7,
  "lastError": null,
  "runCount": 128,
  "running": false
}
```

`category` is one of `offers`, `lifecycle`, `operations`, `maintenance`.

### 22A.2 Update a job
- **`PATCH /automation/jobs/:key`** body `{ "enabled": false }` or `{ "schedule": "0 12 * * *" }` or `{ "params": { ... } }`

The cron expression is validated against node-cron; an invalid one returns
`INVALID_SCHEDULE` (400) rather than being saved and silently never firing. Changes are
applied immediately — no restart. An empty `schedule` clears the override and restores the
job's built-in default.

### 22A.3 Run a job now
- **`POST /automation/jobs/:key/run`** → `{ "key", "status": "ok"|"failed"|"skipped", "affected", "error"? }`

`skipped` means a previous run of that job is still in flight.

### 22A.4 Run history
- **`GET /automation/runs?jobKey=&status=&page=&limit=`**

One row per execution, TTL-expired after 30 days.

**Push safety.** No marketing job calls FCM directly — all of them go through
`services/pushPolicy.service.js`, which drops blocked users, honours
`notificationPreferences`, skips anything already in the `PushDispatch` dedupe ledger,
enforces `PUSH_MAX_PER_USER_PER_DAY`, and defers (rather than drops) during quiet hours.
Transactional order notifications bypass the preference and frequency checks.

---

## 23. File Uploads

A single generic upload endpoint OR domain-specific endpoints — recommend generic:

### 23.1 Upload File
**`POST /uploads`** (multipart/form-data)

Form fields:
| Field | Type | Required |
|---|---|---|
| `file` | binary | yes |
| `purpose` | `product-image` \| `banner` \| `notification-image` \| `category-icon` \| `review-attachment` \| `return-proof` | yes |

Response:
```json
{
  "data": {
    "url": "https://cdn.carnet.in/products/abc123.jpg",
    "publicId": "abc123",
    "width": 800,
    "height": 800,
    "sizeBytes": 84200,
    "mime": "image/jpeg"
  }
}
```

Constraints:
- Max size: 5 MB
- MIME: `image/png`, `image/jpeg`, `image/webp`
- Recommended dimensions:
  - Product image: 800×800
  - Banner: 1200×400
  - Notification: 512×512

### 23.2 Delete Uploaded File
**`DELETE /uploads/:publicId`**

---

## 24. Imports / Exports

### 24.1 Imports (CSV)

All accept `multipart/form-data` with field `file`:

| Endpoint | Imports |
|---|---|
| `POST /products/import` | Products |
| `POST /categories/import` | Categories |
| `POST /inventory/import` | Stock updates |
| `POST /zones/import-pincodes` | Pincode-to-zone mapping |
| `POST /customers/import` | Bulk customer import |

Response:
```json
{
  "data": {
    "imported": 142,
    "failed": 3,
    "errors": [
      { "row": 5, "field": "sku", "message": "Duplicate SKU" }
    ]
  }
}
```

### 24.2 Exports (CSV / PDF)

| Endpoint | Format | Returns |
|---|---|---|
| `POST /orders/export` | CSV | order rows for date/status filters |
| `POST /customers/export` | CSV | customer list |
| `POST /products/export` | CSV | product catalog |
| `POST /inventory/export` | CSV | stock report |
| `POST /payments/export` | CSV | transactions |
| `POST /cod/export` | CSV | COD report |
| `POST /analytics/export` | CSV | analytics rows |
| `POST /analytics/pdf` | PDF | formatted PDF report |

All export endpoints either return the file inline (`Content-Type: text/csv`) or return `{ "downloadUrl": "https://cdn.carnet.in/exports/...csv", "expiresAt": "..." }`.

---

## 25. Real-time / Polling

The following data needs to be fresh — implement with polling OR WebSocket / Server-Sent Events.

| Data | Frequency | Endpoint |
|---|---|---|
| Dashboard KPIs | 30s | `GET /dashboard/stats` |
| Sidebar order count badge | 30s | `GET /orders/counts` → `Placed` |
| Sidebar inbox unread badge | 30s | `GET /inbox/unread-count` |
| Sidebar low-stock badge | 60s | `GET /inventory/summary` → `lowStockCount` |
| Sidebar returns badge | 60s | `GET /returns/summary` → `pending` |
| Active conversation messages | 10s (or WS) | `GET /inbox/conversations/:id` |
| Delivery tracking (in-progress orders) | 30s | `GET /delivery/orders` |
| Notification delivery counts | 30s | `GET /notifications/:id` |

**Recommended:** Use WebSocket for inbox + dashboard stats; polling for everything else.

WebSocket events to emit (if implemented):
```
new_order              → refresh dashboard, increment Placed count
order_status_changed   → update order detail & list views
new_message            → push to inbox + badge
low_stock_triggered    → push notification + badge
```

---

## 26. Error Codes

Standardized error codes the frontend should handle:

| Code | HTTP | Meaning |
|---|---|---|
| `UNAUTHORIZED` | 401 | Token invalid / expired — redirect to /login |
| `FORBIDDEN` | 403 | User lacks permission |
| `NOT_FOUND` | 404 | Resource missing |
| `VALIDATION_ERROR` | 400 | See `error.fields` for per-field messages |
| `CONFLICT` | 409 | Duplicate (SKU, coupon code, email already exists) |
| `INVALID_CREDENTIALS` | 401 | Login failed |
| `RATE_LIMITED` | 429 | Slow down |
| `INTEGRATION_ERROR` | 502 | Razorpay / Shiprocket / FCM upstream failure |
| `INSUFFICIENT_STOCK` | 422 | Stock cannot go negative |
| `IMMUTABLE_RECORD` | 403 | E.g. cannot deactivate Super Admin |
| `EXPIRED` | 410 | Coupon / reset link expired |
| `INTERNAL_ERROR` | 500 | Unhandled server error |

---

## 27. Endpoint Quick Reference

> ✅ = Fully specified above. Total: **~110 endpoints**

### Auth (7)
| Method | Path |
|---|---|
| POST | `/auth/login` |
| POST | `/auth/login/otp/request` |
| POST | `/auth/login/otp/verify` |
| POST | `/auth/forgot-password` |
| POST | `/auth/reset-password` |
| POST | `/auth/refresh` |
| POST | `/auth/logout` |
| GET | `/auth/me` |

### Dashboard (5)
| Method | Path |
|---|---|
| GET | `/dashboard/stats` |
| GET | `/dashboard/revenue-chart` |
| GET | `/dashboard/category-orders` |
| GET | `/dashboard/recent-orders` |
| GET | `/dashboard/top-products` |

### Orders (7)
| Method | Path |
|---|---|
| GET | `/orders` |
| GET | `/orders/counts` |
| GET | `/orders/:id` |
| PATCH | `/orders/:id/status` |
| PATCH | `/orders/:id/internal-note` |
| POST | `/orders/:id/cancel` |
| POST | `/orders/export` |

### Products (8)
| Method | Path |
|---|---|
| GET | `/products` |
| GET | `/products/low-stock` |
| GET | `/products/:id` |
| POST | `/products` |
| PATCH | `/products/:id` |
| DELETE | `/products/:id` |
| PATCH | `/products/bulk` |
| POST | `/products/import` |

### Categories (10)
| Method | Path |
|---|---|
| GET | `/categories` |
| POST | `/categories` |
| PATCH | `/categories/:id` |
| DELETE | `/categories/:id` |
| PATCH | `/categories/:id/toggle` |
| PATCH | `/categories/reorder` |
| POST | `/categories/:categoryId/subcategories` |
| PATCH | `/categories/:categoryId/subcategories/:id` |
| DELETE | `/categories/:categoryId/subcategories/:id` |
| PATCH | `/categories/:categoryId/subcategories/:id/toggle` |
| POST | `/categories/import` |

### Inventory (6)
| Method | Path |
|---|---|
| GET | `/inventory` |
| GET | `/inventory/summary` |
| PATCH | `/inventory/:productId/stock` |
| PATCH | `/inventory/:productId/adjust` |
| POST | `/inventory/:productId/restock-request` |
| POST | `/inventory/import` |
| POST | `/inventory/export` |

### Customers (5)
| Method | Path |
|---|---|
| GET | `/customers` |
| GET | `/customers/summary` |
| GET | `/customers/:id` |
| PATCH | `/customers/:id/status` |
| POST | `/customers/export` |

### Analytics (9)
| Method | Path |
|---|---|
| GET | `/analytics/kpis` |
| GET | `/analytics/daily-revenue` |
| GET | `/analytics/category-revenue` |
| GET | `/analytics/top-products` |
| GET | `/analytics/prepaid-vs-cod` |
| GET | `/analytics/customer-acquisition` |
| GET | `/analytics/new-vs-returning` |
| POST | `/analytics/export` |
| POST | `/analytics/pdf` |

### Coupons (9)
| Method | Path |
|---|---|
| GET | `/coupons` |
| GET | `/coupons/counts` |
| GET | `/coupons/validate` |
| POST | `/coupons` |
| PATCH | `/coupons/:id` |
| DELETE | `/coupons/:id` |
| PATCH | `/coupons/:id/toggle` |
| POST | `/coupons/:id/duplicate` |
| GET | `/coupons/:id/analytics` |

### Payments (5)
| Method | Path |
|---|---|
| GET | `/payments` |
| GET | `/payments/summary` |
| GET | `/payments/method-breakdown` |
| POST | `/payments/:id/refund` |
| POST | `/payments/export` |

### COD (6)
| Method | Path |
|---|---|
| GET | `/cod/orders` |
| GET | `/cod/summary` |
| PATCH | `/cod/:orderId/confirm-collection` |
| PATCH | `/cod/:orderId/retry` |
| POST | `/cod/reconcile` |
| POST | `/cod/export` |

### Reviews (6)
| Method | Path |
|---|---|
| GET | `/reviews` |
| GET | `/reviews/summary` |
| PATCH | `/reviews/:id/approve` |
| PATCH | `/reviews/:id/reject` |
| PATCH | `/reviews/:id/flag` |
| POST | `/reviews/:id/reply` |
| DELETE | `/reviews/:id` |

### Inbox (8)
| Method | Path |
|---|---|
| GET | `/inbox/conversations` |
| GET | `/inbox/conversations/:id` |
| POST | `/inbox/conversations/:id/messages` |
| PATCH | `/inbox/conversations/:id/status` |
| PATCH | `/inbox/conversations/:id/read` |
| GET | `/inbox/unread-count` |
| POST | `/inbox/conversations/:id/quote` |
| GET | `/inbox/quick-replies` |
| POST | `/inbox/quick-replies` |

### Notifications (5)
| Method | Path |
|---|---|
| POST | `/notifications/send` |
| GET | `/notifications/history` |
| GET | `/notifications/:id` |
| DELETE | `/notifications/:id` |
| GET | `/notifications/audience-count` |

### Banners (6)
| Method | Path |
|---|---|
| GET | `/banners` |
| POST | `/banners` |
| PATCH | `/banners/:id` |
| DELETE | `/banners/:id` |
| PATCH | `/banners/:id/toggle` |
| PATCH | `/banners/reorder` |

### Delivery (5)
| Method | Path |
|---|---|
| GET | `/delivery/orders` |
| GET | `/delivery/agents` |
| POST | `/delivery/sync-shiprocket` |
| PATCH | `/delivery/:orderId/tracking` |
| PATCH | `/delivery/:orderId/assign` |

### Returns (6)
| Method | Path |
|---|---|
| GET | `/returns` |
| GET | `/returns/summary` |
| PATCH | `/returns/:id/approve` |
| PATCH | `/returns/:id/reject` |
| POST | `/returns/:id/refund` |
| PATCH | `/returns/:id/complete` |

### Zones (5)
| Method | Path |
|---|---|
| GET | `/zones` |
| POST | `/zones` |
| PATCH | `/zones/:id` |
| DELETE | `/zones/:id` |
| GET | `/zones/lookup` |
| POST | `/zones/import-pincodes` |

### Admin Users (7)
| Method | Path |
|---|---|
| GET | `/admin-users` |
| GET | `/admin-users/permissions` |
| POST | `/admin-users` |
| PATCH | `/admin-users/:id` |
| PATCH | `/admin-users/:id/status` |
| DELETE | `/admin-users/:id` |
| POST | `/admin-users/:id/resend-invitation` |

### Settings (4)
| Method | Path |
|---|---|
| GET | `/settings` |
| PATCH | `/settings` |
| POST | `/settings/payments/test-razorpay` |
| POST | `/settings/shipping/test-shiprocket` |

### Uploads (2)
| Method | Path |
|---|---|
| POST | `/uploads` |
| DELETE | `/uploads/:publicId` |

---

## Appendix A — Third-Party Integrations Required

| Service | Used For | Where |
|---|---|---|
| **Razorpay** | Online payments (UPI, Card, Wallet), refunds | Payments, COD, Orders |
| **Shiprocket** | Delivery agent assignment, AWB, tracking | Delivery, Orders |
| **Firebase FCM** | Push notifications | Notifications |
| **AWS S3 / Cloudinary** | Image storage | Uploads |
| **MSG91** | SMS (OTP, order alerts) | Auth, Orders |
| **SendGrid / AWS SES** | Transactional emails | Auth, Orders, Returns |

## Appendix B — Database Tables Suggested

Minimum tables needed:
1. `admin_users` — admin accounts + roles
2. `customers` — store customers
3. `addresses` — customer addresses
4. `categories` + `subcategories`
5. `products` + `product_variants` + `product_images`
6. `inventory_movements` — stock change audit log
7. `orders` + `order_items` + `order_timeline`
8. `payments`
9. `cod_collections`
10. `returns` + `return_items`
11. `coupons`
12. `coupon_usages`
13. `reviews`
14. `conversations` + `messages`
15. `notifications` + `notification_deliveries`
16. `banners`
17. `zones` + `pincode_zone_map`
18. `settings` (key-value or JSON column)
19. `audit_logs`
20. `sessions` / `refresh_tokens`

## Appendix C — Implementation Notes

- **Soft deletes** recommended for: orders, customers, products, coupons, banners, reviews. Use `deletedAt` timestamp.
- **Audit logging** required for: order status changes, refunds, admin user creation/deactivation, settings changes, customer blocks.
- **Idempotency keys** required for: `POST /payments/:id/refund`, `POST /notifications/send`, `POST /cod/reconcile`.
- **Permission system**: use granular scopes like `orders:read`, `orders:write`, `products:*`, `*` (super admin).
- **Rate limiting**: per-token, per-endpoint. Stricter on `/uploads`, `/notifications/send`, `/auth/login`.
- **CORS**: allow `https://admin.carnetstore.in` (production) and `http://localhost:3000` (dev).

---

*Spec version 1.0 — generated from frontend mock data + UI analysis.*
*Source files audited: 19 pages, 11 mock data files, 6 type files, 12+ feature components.*
*Phone format E.164 India; currency INR; timezone Asia/Kolkata.*
