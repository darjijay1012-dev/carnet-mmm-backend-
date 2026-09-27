import argon2 from "argon2";
import mongoose from "mongoose";
import crypto from "node:crypto";
import AdminUser from "../models/adminUser.model.js";
import RefreshToken from "../../auth/refreshToken.model.js";
import ApiError from "../../../utils/ApiError.js";
import logger from "../../../config/logger.js";
import env from "../../../config/env.js";
import { hashToken } from "../../../utils/jwt.js";
import { sendMail } from "../../../services/mail.service.js";
import { adminInvite } from "../../../services/emailTemplates.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { PERMISSION_CATALOG, ROLE_PRESETS, effectivePermissions } from "../admin.permissions.js";
import { writeAudit } from "../models/auditLog.model.js";

const INVITE_HOURS = 72;

const toPublic = (a) => ({
  id: a._id,
  name: a.name,
  email: a.email,
  phone: a.phone,
  role: a.role,
  // What the admin can actually do (role preset when none stored)…
  permissions: effectivePermissions(a),
  // …and whether that is a customised set or the role's defaults.
  customPermissions: a.role !== "Super Admin" && Array.isArray(a.permissions) && a.permissions.length > 0,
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
  lastLoginAt: a.lastLoginAt ?? null,
  // Invited but has never chosen their own password.
  invitePending: !a.passwordSetAt && !a.lastLoginAt,
  isOnline: a.lastActiveAt ? Date.now() - new Date(a.lastActiveAt).getTime() < 5 * 60 * 1000 : false,
  createdAt: a.createdAt,
});

/** Stored permissions: [] means "use the role preset". */
const storedPermissions = (role, requested) => {
  if (role === "Super Admin" || !requested?.length) return [];
  const preset = ROLE_PRESETS[role]?.permissions ?? [];
  const same = requested.length === preset.length && requested.every((k) => preset.includes(k));
  return same ? [] : [...new Set(requested)];
};

const revokeSessions = (adminId) =>
  RefreshToken.updateMany({ userId: adminId, revokedAt: null }, { $set: { revokedAt: new Date() } });

const activeSuperAdmins = () => AdminUser.countDocuments({ role: "Super Admin", active: true, deletedAt: null });

/**
 * Removing a Super Admin (demote / deactivate / delete) is allowed when it
 * isn't yourself and at least one other active Super Admin remains — so the
 * panel can never be left without someone able to manage admins.
 */
const assertCanRemoveSuperAdmin = async (doc, req, action) => {
  if (doc.role !== "Super Admin") return;
  if (doc._id === req.admin?.id) {
    throw ApiError.forbidden("SELF_PROTECTION", `You can't ${action} your own Super Admin account`);
  }
  if ((await activeSuperAdmins()) <= 1) {
    throw ApiError.forbidden("LAST_SUPER_ADMIN", `Can't ${action} the only active Super Admin`);
  }
};

const assertEmailFree = async (email, exceptId = null) => {
  const clash = await AdminUser.findOne({ email, deletedAt: null, ...(exceptId ? { _id: mongoose.trusted({ $ne: exceptId }) } : {}) }).lean();
  if (clash) throw ApiError.conflict("EMAIL_IN_USE", "Another admin already uses this email");
};

/** Issue a set-password link (72h) and email it. Returns the link + whether mail went out. */
const issueInvite = async (doc, req) => {
  const token = crypto.randomBytes(24).toString("hex");
  doc.passwordResetToken = hashToken(token);
  doc.passwordResetExpiresAt = new Date(Date.now() + INVITE_HOURS * 60 * 60 * 1000);
  doc.invitationSentAt = new Date();
  await doc.save();
  const link = `${env.ADMIN_APP_URL.replace(/\/+$/, "")}/reset-password?token=${token}&invite=1`;
  const mail = adminInvite({ name: doc.name, invitedBy: req.admin?.name, role: doc.role, link, hours: INVITE_HOURS });
  const res = await sendMail({ to: doc.email, ...mail });
  if (!res.sent) logger.warn({ adminId: doc._id }, "admin invite email not sent; share the link manually");
  // The link is returned to the Super Admin as a fallback when email is down.
  return { inviteLink: link, emailSent: Boolean(res.sent) };
};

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
  await assertEmailFree(body.email);
  const initialPassword = body.password ?? crypto.randomBytes(18).toString("base64url");
  const doc = await AdminUser.create({
    name: body.name,
    email: body.email,
    phone: body.phone || null,
    role: body.role,
    permissions: storedPermissions(body.role, body.permissions),
    passwordHash: await argon2.hash(initialPassword),
  });

  let invite = { inviteLink: null, emailSent: false };
  if (body.sendInvite !== false || !body.password) invite = await issueInvite(doc, req);

  await writeAudit({
    req,
    action: "admin_user.create",
    resource: "admin_user",
    resourceId: doc._id,
    after: { ...body, password: body.password ? "***" : undefined },
  });
  return { ...toPublic(doc.toObject()), ...invite };
};

export const update = async (id, body, req) => {
  const doc = await AdminUser.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Admin not found");

  if (body.role && body.role !== doc.role) await assertCanRemoveSuperAdmin(doc, req, "demote");
  if (body.active === false && doc.active) await assertCanRemoveSuperAdmin(doc, req, "deactivate");
  if (body.email && body.email !== doc.email) await assertEmailFree(body.email, doc._id);

  const nextRole = body.role ?? doc.role;
  if (body.name !== undefined) doc.name = body.name;
  if (body.email !== undefined) doc.email = body.email;
  if (body.phone !== undefined) doc.phone = body.phone || null;
  if (body.avatarUrl !== undefined) doc.avatarUrl = body.avatarUrl;
  if (body.role !== undefined) doc.role = body.role;
  if (body.permissions !== undefined || body.role !== undefined) {
    // A role change without explicit permissions resets to the new preset.
    doc.permissions = storedPermissions(nextRole, body.permissions ?? []);
  }
  let signOut = false;
  if (body.active !== undefined && body.active !== doc.active) {
    doc.active = body.active;
    signOut = !body.active;
  }
  if (body.password) {
    doc.passwordHash = await argon2.hash(body.password);
    doc.passwordSetAt = null; // chosen by someone else
    signOut = true;
  }
  // Losing access (role/permissions) takes effect on the next request anyway,
  // since requireAdmin reads the record each time.
  await doc.save();
  if (signOut) await revokeSessions(doc._id);

  await writeAudit({
    req,
    action: "admin_user.update",
    resource: "admin_user",
    resourceId: id,
    after: { ...body, password: body.password ? "***" : undefined },
  });
  return toPublic(doc.toObject());
};

export const setStatus = async (id, { active }, req) => update(id, { active }, req);

export const remove = async (id, req) => {
  const doc = await AdminUser.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Admin not found");
  if (doc._id === req.admin?.id) throw ApiError.forbidden("SELF_PROTECTION", "You can't delete your own account");
  await assertCanRemoveSuperAdmin(doc, req, "delete");
  doc.deletedAt = new Date();
  doc.active = false;
  // The email index is unique across soft-deleted rows too; free the address
  // so the same person can be re-added later.
  doc.email = `deleted+${doc._id.toLowerCase()}+${doc.email}`;
  await doc.save();
  await revokeSessions(doc._id);
  await writeAudit({ req, action: "admin_user.delete", resource: "admin_user", resourceId: id });
  return { deleted: true };
};

export const resendInvitation = async (id, req) => {
  const doc = await AdminUser.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Admin not found");
  const invite = await issueInvite(doc, req);
  await writeAudit({ req, action: "admin_user.resend_invitation", resource: "admin_user", resourceId: id });
  return { sent: invite.emailSent, ...invite };
};

export const permissionsCatalog = async () => ({
  catalog: PERMISSION_CATALOG,
  roles: Object.entries(ROLE_PRESETS).map(([name, v]) => ({
    name,
    description: v.description,
    permissions: v.permissions,
  })),
});
