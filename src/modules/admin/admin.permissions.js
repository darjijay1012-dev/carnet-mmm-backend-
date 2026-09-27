/**
 * Catalog of permission keys available to non-Super-Admin admins.
 * Used by GET /admin/admin-users/permissions to drive the UI checkbox tree.
 */
export const PERMISSION_CATALOG = [
  {
    group: "Dashboard",
    scope: "dashboard",
    items: [{ key: "dashboard:read", label: "View dashboard (sales, recent orders)" }],
  },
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
  // Admin Users is deliberately absent: managing admins is Super-Admin-only
  // (adminUsers.routes.js uses requireSuperAdmin), so a grantable key for it
  // would be a checkbox that does nothing.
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

/**
 * Roles are presets, not hard limits: a new admin starts with their role's
 * permissions, and the Super Admin can then tick/untick individual keys.
 * Admin Users and Automation stay Super-Admin-only regardless.
 *
 * An admin whose stored `permissions` is empty gets the preset for their role
 * (see effectivePermissions). That is what makes admins created before
 * presets existed — all of whom were saved with [] — usable immediately.
 */
const keys = (...scopes) => ALL_PERMISSION_KEYS.filter((k) => scopes.includes(k.split(":")[0]));

export const ROLE_PRESETS = {
  "Super Admin": {
    description: "Everything, including admin users, automation and all settings.",
    permissions: ["*"],
  },
  Admin: {
    description: "Runs the store day to day: everything except admin users and changing settings.",
    permissions: ALL_PERMISSION_KEYS.filter((k) => k !== "settings:write"),
  },
  "Order Manager": {
    description: "Orders, returns, COD, delivery and customer messages.",
    permissions: [
      "dashboard:read",
      ...keys("orders", "returns", "cod", "delivery", "inbox"),
      "customers:read",
      "products:read",
      "inventory:read",
      "payments:read",
      "zones:read",
    ],
  },
  "Catalogue Manager": {
    description: "Products, categories, stock, banners, coupons and reviews.",
    permissions: ["dashboard:read", ...keys("products", "categories", "inventory", "banners", "coupons", "reviews"), "analytics:read"],
  },
  Support: {
    description: "Answers customers: inbox, reviews, and read-only orders and returns.",
    permissions: ["orders:read", "returns:read", "returns:write", "customers:read", "products:read", ...keys("inbox", "reviews")],
  },
  "Delivery Agent": {
    description: "Delivery tracking only.",
    permissions: ["orders:read", ...keys("delivery")],
  },
};

export const ADMIN_ROLES = Object.keys(ROLE_PRESETS);

/** Permissions actually in force for an admin. */
export const effectivePermissions = (admin) => {
  if (!admin) return [];
  if (admin.role === "Super Admin") return ["*"];
  if (Array.isArray(admin.permissions) && admin.permissions.length) return admin.permissions;
  return ROLE_PRESETS[admin.role]?.permissions ?? [];
};

/** Same matching as requirePerms: exact key, `scope:*`, or `*`. */
export const hasPermission = (granted, need) => {
  if (granted.includes("*") || granted.includes(need)) return true;
  const [scope] = need.split(":");
  return granted.includes(`${scope}:*`);
};
