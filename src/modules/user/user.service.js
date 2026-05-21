import ApiError from "../../utils/ApiError.js";
import { checkVerification } from "../../services/twilio.service.js";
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
  if (payload.email !== undefined) user.email = payload.email;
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

export const changePhone = async (userId, { newPhone, otp }) => {
  const existing = await User.findByPhone(newPhone);
  if (existing && existing._id !== userId) {
    throw ApiError.conflict("PHONE_IN_USE", "This phone number is already linked to another account");
  }
  const result = await checkVerification(newPhone, otp);
  if (!result.approved) throw ApiError.badRequest("INVALID_OTP", "Invalid OTP", { field: "otp" });

  const user = await User.findById(userId);
  if (!user) throw ApiError.notFound("USER_NOT_FOUND");
  user.phone = newPhone;
  user.phoneVerified = true;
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
  await User.updateOne(
    { _id: userId },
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
