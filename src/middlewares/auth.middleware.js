import { verifyToken } from "../utils/jwt.js";
import ApiError from "../utils/ApiError.js";
import User from "../modules/user/user.model.js";

const extractBearer = (req) => {
  const h = req.header("authorization");
  if (!h || !h.toLowerCase().startsWith("bearer ")) return null;
  return h.slice(7).trim() || null;
};

/**
 * Require a valid access token. Sets `req.user` and `req.auth` (token claims).
 */
export const requireAuth = async (req, _res, next) => {
  try {
    const token = extractBearer(req);
    if (!token) throw ApiError.unauthorized("MISSING_TOKEN", "Missing access token");

    const claims = await verifyToken(token, "access");
    const user = await User.findById(claims.sub).lean();
    if (!user) throw ApiError.unauthorized("USER_NOT_FOUND", "Account no longer exists");
    if (user.isBlocked) throw ApiError.forbidden("ACCOUNT_BLOCKED", "Account is blocked");

    req.auth = claims;
    req.user = { ...user, id: user._id };
    next();
  } catch (err) {
    next(err);
  }
};

/**
 * Best-effort auth — populates `req.user` if a valid token is present, but never rejects.
 * Useful for endpoints that adapt behaviour for guests vs members.
 */
export const optionalAuth = async (req, _res, next) => {
  try {
    const token = extractBearer(req);
    if (!token) return next();
    const claims = await verifyToken(token, "access").catch(() => null);
    if (!claims) return next();
    const user = await User.findById(claims.sub).lean();
    if (user && !user.isBlocked) {
      req.auth = claims;
      req.user = { ...user, id: user._id };
    }
    next();
  } catch {
    next();
  }
};

/** Restrict to specific roles. */
export const requireRoles = (...allowed) => (req, _res, next) => {
  const roles = req.user?.roles ?? [];
  if (!roles.some((r) => allowed.includes(r))) {
    return next(ApiError.forbidden("FORBIDDEN", "Insufficient permissions"));
  }
  next();
};
