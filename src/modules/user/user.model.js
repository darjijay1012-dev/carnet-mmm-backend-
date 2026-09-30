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
    // Email is the identity. A user proves who they are either with a code sent
    // here or with the password they set (which itself was only accepted after
    // the address was verified by a code).
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    emailVerified: { type: Boolean, default: false },
    // argon2id hash. `select: false` keeps it out of every query that does not
    // ask for it with `+passwordHash`, so no list/export/admin mapper can leak
    // it by accident. Null for accounts created before passwords existed —
    // those still sign in by email code, or set one via "Forgot password".
    passwordHash: { type: String, default: null, select: false },
    // Non-secret twin of passwordHash, so profiles can say whether a password
    // exists without ever loading the hash.
    passwordSetAt: { type: Date, default: null },
    // Collected at signup and printed on every order, but NOT an auth factor.
    // Unique only among real numbers — see the partial index below.
    phone: { type: String, default: null, trim: true },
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

// One account per mobile number, counting real numbers only. Partial rather
// than sparse because `phone` defaults to null and a sparse index still indexes
// an explicit null — the second phoneless account would collide. The legacy
// `phone_1` index is dropped at boot by config/indexMigrations.js.
userSchema.index(
  { phone: 1 },
  { name: "phone_unique", unique: true, partialFilterExpression: { phone: { $type: "string" } } },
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
    delete ret.passwordHash;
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
    hasPassword: Boolean(this.passwordSetAt),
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
