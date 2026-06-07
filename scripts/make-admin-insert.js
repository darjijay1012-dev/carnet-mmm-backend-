/**
 * Generate a MongoDB insertOne(...) for an AdminUser with YOUR own password.
 * The plaintext is hashed with argon2 (same as the app), never stored as-is.
 *
 * Usage:
 *   node scripts/make-admin-insert.js "<email>" "<plaintextPassword>" ["<name>"] ["<role>"]
 *
 * Example:
 *   node scripts/make-admin-insert.js admin@carnet.com "MyStrongPass@1" "Jane Doe" "Super Admin"
 */
import argon2 from "argon2";
import { ulid } from "ulid";

const [, , emailArg, passwordArg, nameArg, roleArg] = process.argv;

if (!emailArg || !passwordArg) {
  console.error('Usage: node scripts/make-admin-insert.js "<email>" "<password>" ["<name>"] ["<role>"]');
  process.exit(1);
}

const email = emailArg.toLowerCase();
const name = nameArg ?? "Super Admin";
const role = roleArg ?? "Super Admin"; // "Super Admin" | "Admin" | "Delivery Agent"

const passwordHash = await argon2.hash(passwordArg);
const _id = `AU_${ulid()}`;
const now = new Date().toISOString();

const doc = {
  _id,
  name,
  email,
  phone: null,
  passwordHash,
  role,
  permissions: [],
  avatarUrl: null,
  active: true,
  lastActiveAt: null,
  lastLoginAt: null,
  invitationToken: null,
  invitationSentAt: null,
  passwordResetToken: null,
  passwordResetExpiresAt: null,
  deletedAt: null,
};

console.log("\n// Paste into mongosh (createdAt/updatedAt use real Date objects):");
console.log(
  `db.adminusers.insertOne(${JSON.stringify(doc, null, 2)
    .replace(/\n}$/, ',\n  "createdAt": new Date("' + now + '"),\n  "updatedAt": new Date("' + now + '")\n}')})`,
);
console.log("");
