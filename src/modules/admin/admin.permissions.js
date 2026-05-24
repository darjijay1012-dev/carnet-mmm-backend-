/**
 * Catalog of permission keys available to non-Super-Admin admins.
 * Used by GET /admin/admin-users/permissions to drive the UI checkbox tree.
 */
export const PERMISSION_CATALOG = [
  {
    group: "Orders",
    scope: "orders",
    items: [
      { key: "orders:read", label: "View orders" },
      { key: "orders:write", label: "Update order status / cancel" },
      { key: "orders:export", label: "Export orders" },
    ],
  },
  {
    group: "Products",
    scope: "products",
    items: [
      { key: "products:read", label: "View products" },
      { key: "products:write", label: "Create / update products" },
      { key: "products:delete", label: "Delete products" },
    ],
  },
  {
    group: "Categories",
    scope: "categories",
    items: [
      { key: "categories:read", label: "View categories" },
      { key: "categories:write", label: "Manage categories" },
    ],
  },
  {
    group: "Inventory",
    scope: "inventory",
    items: [
      { key: "inventory:read", label: "View inventory" },
      { key: "inventory:write", label: "Adjust stock" },
    ],
  },
  {
    group: "Customers",
    scope: "customers",
    items: [
      { key: "customers:read", label: "View customers" },
      { key: "customers:write", label: "Block / unblock customers" },
    ],
  },
  {
    group: "Analytics",
    scope: "analytics",
    items: [{ key: "analytics:read", label: "View analytics" }],
  },
  {
    group: "Coupons",
    scope: "coupons",
    items: [
      { key: "coupons:read", label: "View coupons" },
      { key: "coupons:write", label: "Manage coupons" },
    ],
  },
  {
    group: "Payments",
    scope: "payments",
    items: [
      { key: "payments:read", label: "View payments" },
      { key: "payments:refund", label: "Issue refunds" },
    ],
  },
  {
    group: "COD",
    scope: "cod",
    items: [
      { key: "cod:read", label: "View COD orders" },
      { key: "cod:write", label: "Confirm / reconcile COD" },
    ],
  },
  {
    group: "Reviews",
    scope: "reviews",
    items: [
      { key: "reviews:read", label: "View reviews" },
      { key: "reviews:moderate", label: "Approve / reject reviews" },
    ],
  },
  {
    group: "Inbox",
    scope: "inbox",
    items: [
      { key: "inbox:read", label: "Read messages" },
      { key: "inbox:write", label: "Reply to messages" },
    ],
  },
  {
    group: "Notifications",
    scope: "notifications",
    items: [
      { key: "notifications:read", label: "View notifications" },
      { key: "notifications:send", label: "Send push notifications" },
    ],
  },
  {
    group: "Banners",
    scope: "banners",
    items: [
      { key: "banners:read", label: "View banners" },
      { key: "banners:write", label: "Manage banners" },
    ],
  },
  {
    group: "Delivery",
    scope: "delivery",
    items: [
      { key: "delivery:read", label: "View delivery tracking" },
      { key: "delivery:write", label: "Assign / update tracking" },
    ],
  },
  {
    group: "Returns",
    scope: "returns",
    items: [
      { key: "returns:read", label: "View returns" },
      { key: "returns:write", label: "Approve / reject / refund returns" },
    ],
  },
  {
    group: "Zones",
    scope: "zones",
    items: [
      { key: "zones:read", label: "View delivery zones" },
      { key: "zones:write", label: "Manage delivery zones" },
    ],
  },
  {
    group: "Admin Users",
    scope: "admin-users",
    items: [
      { key: "admin-users:read", label: "View admin users" },
      { key: "admin-users:write", label: "Manage admin users (Super Admin)" },
    ],
  },
  {
    group: "Settings",
    scope: "settings",
    items: [
      { key: "settings:read", label: "View settings" },
      { key: "settings:write", label: "Update settings" },
    ],
  },
];

export const ALL_PERMISSION_KEYS = PERMISSION_CATALOG.flatMap((g) => g.items.map((i) => i.key));
