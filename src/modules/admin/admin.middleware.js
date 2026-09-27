import { verifyToken } from "../../utils/jwt.js";
import ApiError from "../../utils/ApiError.js";
import AdminUser from "./models/adminUser.model.js";
import { effectivePermissions, hasPermission } from "./admin.permissions.js";

const extractBearer = (req) => {
  const h = req.header("authorization");
  if (!h || !h.toLowerCase().startsWith("bearer ")) return null;
  return h.slice(7).trim() || null;
};

/**
 * Require a valid admin access token. Sets `req.admin` (full document, sans secrets)
 * and `req.adminAuth` (token claims). Admin tokens carry `aud: "carnet-admin"`.
 */
export const requireAdmin = async (req, _res, next) => {
  try {
    const token = extractBearer(req);
    if (!token) throw ApiError.unauthorized("UNAUTHORIZED", "Missing access token");
    const claims = await verifyToken(token, "access");
    if (claims.kind !== "admin") {
      throw ApiError.unauthorized("UNAUTHORIZED", "Not an admin token");
    }
    const admin = await AdminUser.findById(claims.sub).lean();
    if (!admin || admin.deletedAt) throw ApiError.unauthorized("UNAUTHORIZED", "Admin no longer exists");
    if (!admin.active) throw ApiError.forbidden("ACCOUNT_DISABLED", "Admin account is disabled");

    // touch lastActiveAt opportunistically (non-blocking)
    AdminUser.updateOne({ _id: admin._id }, { $set: { lastActiveAt: new Date() } }).catch(() => {});

    req.adminAuth = claims;
    // Role presets fill in for admins stored without explicit permissions.
    admin.permissions = effectivePermissions(admin);
    req.admin = { ...admin, id: admin._id };
    next();
  } catch (err) {
    next(err);
  }
};

/**
 * Permission gate. Super Admin (`*`) always passes. Otherwise the admin must
 * hold at least one matching permission. Patterns:
 *   - "orders:read" — exact key
 *   - "orders:*"    — wildcard scope (admin can hold "orders:*" to satisfy any "orders:..." check)
 *   - "*"           — global wildcard
 */
export const requirePerms = (...required) => (req, _res, next) => {
  const role = req.admin?.role;
  const granted = req.admin?.permissions ?? [];
  if (role === "Super Admin" || granted.includes("*")) return next();

  const has = (need) => {
    if (granted.includes(need)) return true;
    const [scope] = need.split(":");
    if (granted.includes(`${scope}:*`)) return true;
    return false;
  };

  const okAll = required.every(has);
  if (okAll) return next();
  return next(ApiError.forbidden("FORBIDDEN", "Insufficient permissions"));
};

/** Passes when the admin holds ANY of the given permissions. */
export const requireAnyPerm = (...options) => (req, _res, next) => {
  const granted = req.admin?.role === "Super Admin" ? ["*"] : req.admin?.permissions ?? [];
  if (options.some((need) => hasPermission(granted, need))) return next();
  return next(ApiError.forbidden("FORBIDDEN", "Insufficient permissions"));
};

/** Convenience guard for Super Admin-only endpoints. */
export const requireSuperAdmin = (req, _res, next) => {
  if (req.admin?.role !== "Super Admin") {
    return next(ApiError.forbidden("FORBIDDEN", "Super Admin only"));
  }
  next();
};
