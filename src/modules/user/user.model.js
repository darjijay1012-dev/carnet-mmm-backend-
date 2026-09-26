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
    // Email is the identity and the only authentication factor — a user proves
    // who they are with a code sent here and nothing else.
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    emailVerified: { type: Boolean, default: false },
    // Collected at signup and printed on every order, but NOT an auth factor.
    // Sparse-unique keeps a number from being claimed twice while still allowing
    // the field to be absent.
    phone: { type: String, default: null, unique: true, sparse: true, trim: true },
    // Retained for API shape stability; nothing verifies a phone any more.
    phoneVerified: { type: Boolean, default: false },
    name: { type: String, default: null, trim: true },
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
    emailVerified: this.emailVerified,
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

userSchema.statics.findByEmail = function (email) {
  // Always normalized: the unique index is case-sensitive, so a raw lookup would
  // miss "A@x.com" for a document stored as "a@x.com".
  return this.findOne({ email: String(email ?? "").trim().toLowerCase() });
};

userSchema.statics.findByPhone = function (phone) {
  return this.findOne({ phone });
};

const User = mongoose.models.User || mongoose.model("User", userSchema);
export default User;
