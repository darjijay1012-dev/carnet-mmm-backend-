import argon2 from "argon2";
import crypto from "node:crypto";
import AdminUser from "../models/adminUser.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { PERMISSION_CATALOG } from "../admin.permissions.js";
import { writeAudit } from "../models/auditLog.model.js";

const toPublic = (a) => ({
  id: a._id,
  name: a.name,
  email: a.email,
  phone: a.phone,
  role: a.role,
  permissions: a.role === "Super Admin" ? ["*"] : a.permissions,
  initials:
    (a.name ?? "")
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((p) => p[0].toUpperCase())
      .join("") || "?",
  avatarUrl: a.avatarUrl ?? null,
  active: a.active,
  lastActive: a.lastActiveAt,
  isOnline: a.lastActiveAt ? Date.now() - new Date(a.lastActiveAt).getTime() < 5 * 60 * 1000 : false,
  createdAt: a.createdAt,
});

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const filter = { deletedAt: null };
  if (q.role && q.role !== "All") filter.role = q.role;
  if (q.active !== undefined) filter.active = q.active;
  if (q.search) {
    const r = new RegExp(q.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ name: r }, { email: r }, { phone: r }];
  }
  const [docs, total] = await Promise.all([
    AdminUser.find(filter).sort({ createdAt: -1 }).skip(skip).limit(limit).lean(),
    AdminUser.countDocuments(filter),
  ]);
  return { data: docs.map(toPublic), meta: buildMeta(page, limit, total) };
};

export const create = async (body, req) => {
  const existing = await AdminUser.findOne({ email: body.email.toLowerCase(), deletedAt: null });
  if (existing) throw ApiError.conflict("CONFLICT", "Email already in use");

  const initialPassword = body.password ?? crypto.randomBytes(12).toString("base64url");
  const invitationToken = crypto.randomBytes(24).toString("hex");
  const doc = await AdminUser.create({
    name: body.name,
    email: body.email,
    phone: body.phone ?? null,
    role: body.role,
    permissions: body.role === "Super Admin" ? [] : body.permissions ?? [],
    passwordHash: await argon2.hash(initialPassword),
    invitationToken,
    invitationSentAt: new Date(),
  });
  // TODO: dispatch invitation email with link including invitationToken.
  await writeAudit({ req, action: "admin_user.create", resource: "admin_user", resourceId: doc._id, after: { ...body, password: "***" } });
  return {
    ...toPublic(doc.toObject()),
    ...(process.env.NODE_ENV !== "production" ? { devInitialPassword: initialPassword, devInvitationToken: invitationToken } : {}),
  };
};

export const update = async (id, body, req) => {
  const doc = await AdminUser.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Admin not found");
  if (body.role && doc.role === "Super Admin" && body.role !== "Super Admin") {
    throw ApiError.forbidden("IMMUTABLE_RECORD", "Cannot demote Super Admin");
  }
  if (body.name !== undefined) doc.name = body.name;
  if (body.phone !== undefined) doc.phone = body.phone;
  if (body.role !== undefined) doc.role = body.role;
  if (body.permissions !== undefined) doc.permissions = body.role === "Super Admin" ? [] : body.permissions;
  if (body.avatarUrl !== undefined) doc.avatarUrl = body.avatarUrl;
  await doc.save();
  await writeAudit({ req, action: "admin_user.update", resource: "admin_user", resourceId: id, after: body });
  return toPublic(doc.toObject());
};

export const setStatus = async (id, { active }, req) => {
  const doc = await AdminUser.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Admin not found");
  if (doc.role === "Super Admin" && !active) {
    throw ApiError.forbidden("IMMUTABLE_RECORD", "Super Admin cannot be deactivated");
  }
  doc.active = active;
  await doc.save();
  await writeAudit({ req, action: "admin_user.status", resource: "admin_user", resourceId: id, after: { active } });
  return toPublic(doc.toObject());
};

export const remove = async (id, req) => {
  const doc = await AdminUser.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Admin not found");
  if (doc.role === "Super Admin") {
    throw ApiError.forbidden("IMMUTABLE_RECORD", "Super Admin cannot be deleted");
  }
  doc.deletedAt = new Date();
  doc.active = false;
  await doc.save();
  await writeAudit({ req, action: "admin_user.delete", resource: "admin_user", resourceId: id });
  return { deleted: true };
};

export const resendInvitation = async (id, req) => {
  const doc = await AdminUser.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Admin not found");
  doc.invitationToken = crypto.randomBytes(24).toString("hex");
  doc.invitationSentAt = new Date();
  await doc.save();
  await writeAudit({ req, action: "admin_user.resend_invitation", resource: "admin_user", resourceId: id });
  // TODO: dispatch invitation email.
  return {
    sent: true,
    ...(process.env.NODE_ENV !== "production" ? { devInvitationToken: doc.invitationToken } : {}),
  };
};

export const permissionsCatalog = async () => ({
  catalog: PERMISSION_CATALOG,
});
