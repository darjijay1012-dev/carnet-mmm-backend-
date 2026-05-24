/**
 * Bootstraps an initial Super Admin and the default Settings document.
 *
 * Usage:
 *   node src/modules/admin/seed.admin.js
 *
 * Reads SEED_ADMIN_EMAIL, SEED_ADMIN_PASSWORD, SEED_ADMIN_NAME from env.
 * Falls back to admin@huseni.com / Huseni@123 / "Super Admin" for local dev.
 */
import argon2 from "argon2";
import { connectDatabase, disconnectDatabase } from "../../config/database.js";
import logger from "../../config/logger.js";
import AdminUser from "./models/adminUser.model.js";
import Settings, { DEFAULT_SETTINGS } from "./models/settings.model.js";

const run = async () => {
  await connectDatabase();

  const email = (process.env.SEED_ADMIN_EMAIL ?? "admin@huseni.com").toLowerCase();
  const password = process.env.SEED_ADMIN_PASSWORD ?? "Huseni@123";
  const name = process.env.SEED_ADMIN_NAME ?? "Super Admin";

  let existing = await AdminUser.findOne({ email, deletedAt: null });
  if (existing) {
    logger.info({ email }, "Super admin already exists — skipping create");
  } else {
    const doc = await AdminUser.create({
      name,
      email,
      role: "Super Admin",
      permissions: [],
      passwordHash: await argon2.hash(password),
      active: true,
    });
    logger.info({ id: doc._id, email: doc.email }, "Super admin created");
  }

  const settings = await Settings.findById("GLOBAL");
  if (!settings) {
    await Settings.create({ _id: "GLOBAL", ...DEFAULT_SETTINGS });
    logger.info("Default settings document created");
  } else {
    logger.info("Settings document already present — leaving untouched");
  }

  await disconnectDatabase();
};

run().catch((err) => {
  logger.fatal({ err }, "Admin seed failed");
  process.exit(1);
});
