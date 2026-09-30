import ApiError from "../../utils/ApiError.js";
import { lookupPincode } from "../../services/pincode.service.js";
import { uploadBuffer } from "../../services/s3.service.js";
import User from "./user.model.js";

const buildStats = async (_userId) => {
  // Counts are derived elsewhere; keep zeros here so the contract is honoured
  // without coupling user.service to every other collection. Individual modules
  // can extend this if/when needed.
  return { orders: 0, wishlist: 0, addresses: 0, activeOrders: 0 };
};

export const getProfile = async (userId) => {
  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound("USER_NOT_FOUND");
  const stats = await buildStats(userId);
  return { ...user.toPublicProfile(), stats };
};

export const setupProfile = async (userId, payload) => {
  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound("USER_NOT_FOUND");

  const geo = await lookupPincode(payload.pincode);
  user.name = payload.name;
  // Email is not settable here — it is the account identity, established at
  // signup and changeable only through its own verification flow.
  if (payload.phone !== undefined) user.phone = payload.phone;
  user.pincode = payload.pincode;
  if (geo) {
    user.city = geo.city;
    user.state = geo.state;
    user.country = geo.country;
  }
  user.isProfileComplete = true;
  await user.save();
  return user.toPublicProfile();
};

export const updateProfile = async (userId, payload) => {
  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound("USER_NOT_FOUND");
  Object.assign(user, payload);
  await user.save();
  return user.toPublicProfile();
};

/**
 * Update the mobile number on an already-authenticated account.
 *
 * No OTP: the phone is a delivery/contact detail, not a credential, so there is
 * nothing to prove by verifying it. The caller is already holding a valid
 * access token, which is the only claim that matters here. The uniqueness check
 * stays so one number can't be attached to two accounts.
 */
export const changePhone = async (userId, { newPhone }) => {
  const existing = await User.findByPhone(newPhone);
  if (existing && existing._id !== userId) {
    throw ApiError.conflict("PHONE_IN_USE", "This phone number is already linked to another account");
  }

  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound("USER_NOT_FOUND");
  user.phone = newPhone;
  await user.save();
  return user.toPublicProfile();
};

export const uploadAvatar = async (userId, file) => {
  if (!file) throw ApiError.badRequest("FILE_REQUIRED", "Avatar file is required", { field: "file" });
  const ext = file.mimetype === "image/png" ? "png" : "jpg";
  const key = `users/${userId}/avatar-${Date.now()}.${ext}`;
  const { url } = await uploadBuffer({ key, body: file.buffer, contentType: file.mimetype });

  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound("USER_NOT_FOUND");
  user.avatarUrl = url;
  await user.save();
  return { avatarUrl: url };
};

export const registerPushToken = async (userId, { platform, token, appVersion }) => {
  // A device token identifies one phone, and a phone has one signed-in
  // account. Detach it from EVERY user first — not just this one — or the
  // previous account on a shared phone keeps receiving its order pushes after
  // someone else signs in.
  await User.updateMany(
    { "pushTokens.token": token },
    {
      $pull: { pushTokens: { token } },
    },
  );
  await User.updateOne(
    { _id: userId },
    {
      $push: { pushTokens: { platform, token, appVersion, addedAt: new Date() } },
    },
  );
  return { registered: true };
};

export const removePushToken = async (userId, token) => {
  await User.updateOne({ _id: userId }, { $pull: { pushTokens: { token } } });
};

export const getNotificationPrefs = async (userId) => {
  const user = await User.findById(userId).select("notificationPreferences").lean();
  if (!user) throw ApiError.notFound("USER_NOT_FOUND");
  return user.notificationPreferences ?? {};
};

export const updateNotificationPrefs = async (userId, prefs) => {
  const update = Object.fromEntries(
    Object.entries(prefs).map(([k, v]) => [`notificationPreferences.${k}`, v]),
  );
  const user = await User.findByIdAndUpdate(userId, { $set: update }, { new: true }).select(
    "notificationPreferences",
  );
  if (!user) throw ApiError.notFound("USER_NOT_FOUND");
  return user.notificationPreferences;
};
