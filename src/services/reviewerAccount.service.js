import env from "../config/env.js";
import logger from "../config/logger.js";
import { normalizeEmail } from "../utils/email.js";
import User from "../modules/user/user.model.js";
import Address from "../modules/address/address.model.js";

/**
 * Google Play review account.
 *
 * Reviewers cannot read a code mailed to an inbox we own, so one fixed address
 * signs in with a fixed code (REVIEWER_EMAIL / REVIEWER_OTP) and no email is
 * sent. Everything after sign-in is the normal customer path: real cart, real
 * checkout, real orders — so the review exercises the app end to end.
 *
 * Turn it off with REVIEWER_LOGIN_ENABLED=false once the app is approved; the
 * account itself is left in place so its orders stay readable.
 */

export const isReviewerEmail = (email) =>
  env.REVIEWER_LOGIN_ENABLED && normalizeEmail(email ?? "") === normalizeEmail(env.REVIEWER_EMAIL);

/**
 * Creates the reviewer user, and a default delivery address so checkout works
 * on the first try, if they do not exist yet. Idempotent; runs at boot.
 */
export const ensureReviewerAccount = async () => {
  if (!env.REVIEWER_LOGIN_ENABLED) return;
  const email = normalizeEmail(env.REVIEWER_EMAIL);

  let user = await User.findByEmail(email);
  if (!user) {
    user = await User.create({
      email,
      emailVerified: true,
      name: "Play Reviewer",
      isProfileComplete: true,
    });
    logger.info({ userId: user._id }, "Reviewer account created.");
  } else if (user.isBlocked) {
    user.isBlocked = false;
    await user.save();
  }

  const hasAddress = await Address.exists({ userId: user._id, isDeleted: false });
  if (!hasAddress) {
    await Address.create({
      userId: user._id,
      type: "home",
      name: "Play Reviewer",
      phone: "9999999999",
      line1: "Station Road",
      city: "Godhra",
      state: "Gujarat",
      pincode: "389001",
      isDefault: true,
    });
    logger.info({ userId: user._id }, "Reviewer default address created.");
  }
};
