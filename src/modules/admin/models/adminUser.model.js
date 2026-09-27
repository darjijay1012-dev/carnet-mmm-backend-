import mongoose from "mongoose";
import { ulid } from "ulid";

const { Schema } = mongoose;

// Mirrors ROLE_PRESETS in admin.permissions.js (append only).
const ADMIN_ROLES = ["Super Admin", "Admin", "Order Manager", "Catalogue Manager", "Support", "Delivery Agent"];

const newAdminUserId = () => `AU_${ulid()}`;

const initialsOf = (name = "") =>
  name
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("") || "?";

const adminUserSchema = new Schema(
  {
    _id: { type: String, default: newAdminUserId },
    name: { type: String, required: true, trim: true },
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, index: true },
    phone: { type: String, default: null, trim: true },
    passwordHash: { type: String, required: true, select: false },
    role: { type: String, enum: ADMIN_ROLES, default: "Admin", index: true },
    permissions: { type: [String], default: [] },
    avatarUrl: { type: String, default: null },
    active: { type: Boolean, default: true, index: true },
    lastActiveAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },
    invitationToken: { type: String, default: null, select: false },
    invitationSentAt: { type: Date, default: null },
    // Set when the admin chooses their own password (invite link / reset /
    // change-password). Null means they are still on a password someone else set.
    passwordSetAt: { type: Date, default: null },
    passwordResetToken: { type: String, default: null, select: false },
    passwordResetExpiresAt: { type: Date, default: null, select: false },
    deletedAt: { type: Date, default: null, index: true },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret._id;
        delete ret.passwordHash;
        delete ret.invitationToken;
        delete ret.passwordResetToken;
        delete ret.passwordResetExpiresAt;
        return ret;
      },
    },
  },
);

adminUserSchema.virtual("initials").get(function () {
  return initialsOf(this.name);
});

adminUserSchema.virtual("isOnline").get(function () {
  if (!this.lastActiveAt) return false;
  return Date.now() - new Date(this.lastActiveAt).getTime() < 5 * 60 * 1000;
});

adminUserSchema.methods.toPublic = function () {
  return {
    id: this._id,
    name: this.name,
    email: this.email,
    phone: this.phone,
    role: this.role,
    permissions: this.permissions,
    initials: initialsOf(this.name),
    avatarUrl: this.avatarUrl,
    active: this.active,
    lastActive: this.lastActiveAt,
    isOnline: this.isOnline,
    createdAt: this.createdAt,
  };
};

adminUserSchema.statics.findActiveByEmail = function (email) {
  return this.findOne({ email: email.toLowerCase(), deletedAt: null }).select("+passwordHash");
};

const AdminUser = mongoose.models.AdminUser || mongoose.model("AdminUser", adminUserSchema);

export { ADMIN_ROLES, initialsOf, newAdminUserId };
export default AdminUser;
