import mongoose from "mongoose";
import { newUserId } from "../../utils/ids.js";

const { Schema } = mongoose;

const notificationPrefsSchema = new Schema(
  {
    orderUpdates: { type: Boolean, default: true },
    promotions: { type: Boolean, default: true },
    newArrivals: { type: Boolean, default: false },
  },
  { _id: false },
);

const pushTokenSchema = new Schema(
  {
    token: { type: String, required: true },
    platform: { type: String, enum: ["android", "ios"], required: true },
    appVersion: { type: String },
    addedAt: { type: Date, default: () => new Date() },
  },
  { _id: false },
);

const userSchema = new Schema(
  {
    _id: { type: String, default: newUserId },
    phone: { type: String, required: true, unique: true, index: true, trim: true },
    phoneVerified: { type: Boolean, default: false },
    name: { type: String, default: null, trim: true },
    email: { type: String, default: null, lowercase: true, trim: true, index: true, sparse: true },
    dob: { type: Date, default: null },
    gender: { type: String, enum: ["male", "female", "other", null], default: null },
    pincode: { type: String, default: null },
    city: { type: String, default: null },
    state: { type: String, default: null },
    country: { type: String, default: "IN" },
    avatarUrl: { type: String, default: null },
    isProfileComplete: { type: Boolean, default: false },
    isBlocked: { type: Boolean, default: false },
    roles: { type: [String], default: ["user"] },
    notificationPreferences: { type: notificationPrefsSchema, default: () => ({}) },
    pushTokens: { type: [pushTokenSchema], default: [] },
    recentSearches: { type: [String], default: [] },
    lastLoginAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true, versionKey: false },
    toObject: { virtuals: true, versionKey: false },
  },
);

// expose `id` instead of `_id` to clients
userSchema.virtual("id").get(function () {
  return this._id;
});

userSchema.set("toJSON", {
  virtuals: true,
  versionKey: false,
  transform(_doc, ret) {
    ret.id = ret._id;
    delete ret._id;
    delete ret.pushTokens;
    return ret;
  },
});

userSchema.methods.toPublicProfile = function () {
  return {
    id: this._id,
    name: this.name,
    email: this.email,
    phone: this.phone,
    phoneVerified: this.phoneVerified,
    dob: this.dob,
    gender: this.gender,
    pincode: this.pincode,
    city: this.city,
    state: this.state,
    avatarUrl: this.avatarUrl,
    isProfileComplete: this.isProfileComplete,
    createdAt: this.createdAt,
  };
};

userSchema.statics.findByPhone = function (phone) {
  return this.findOne({ phone });
};

const User = mongoose.models.User || mongoose.model("User", userSchema);
export default User;
