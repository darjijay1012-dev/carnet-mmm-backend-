import { verifyToken } from "../utils/jwt.js";
import ApiError from "../utils/ApiError.js";
import { requireAuth } from "./auth.middleware.js";
import { requireAdmin } from "../modules/admin/admin.middleware.js";

/**
 * Accept either a customer access token or an admin access token.
 *
 * Both token families are signed the same way and are told apart by the `kind`
 * claim, which `requireAdmin` already checks. This bridge peeks at that claim
 * and delegates to whichever existing guard applies, so neither guard is
 * loosened and no new role is introduced — the delegate still performs its own
 * full verification, account lookup, and blocked/disabled checks.
 *
 * The double verify is deliberate: reusing the guards unmodified is worth more
 * than saving one signature check on a low-traffic route.
 *
 * Sets `req.user` (customer path) or `req.admin` (admin path). Downstream code
 * decides authorisation from whichever is populated.
 */
export const requireCustomerOrAdmin = async (req, res, next) => {
  try {
    const header = req.header("authorization");
    const token =
      header && header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : null;
    if (!token) throw ApiError.unauthorized("MISSING_TOKEN", "Missing access token");

    const claims = await verifyToken(token, "access");
    return claims.kind === "admin"
      ? requireAdmin(req, res, next)
      : requireAuth(req, res, next);
  } catch (err) {
    return next(err);
  }
};

export default requireCustomerOrAdmin;
