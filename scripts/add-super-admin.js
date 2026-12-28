/**
 * Add one Super Admin to the database in `.env` (PRODUCTION). It only ever
 * inserts that one new admin: nobody who is already there is changed.
 *
 *   node scripts/add-super-admin.js <email> "<name>"
 *
 * The password is asked for and not shown while typing, so it never ends up in
 * the terminal history. Nothing is written until you type ADD at the end;
 * Ctrl+C before that leaves everything as it was.
 *
 * For the local database run it with the local settings instead:
 *   node --import ./scripts/local-env.mjs scripts/add-super-admin.js <email> "<name>"
 */
import readline from "node:readline";
import argon2 from "argon2";
import mongoose from "mongoose";
import env from "../src/config/env.js";

// This must not create collections or indexes just by connecting.
mongoose.set("autoIndex", false);
mongoose.set("autoCreate", false);
const { default: AdminUser } = await import("../src/modules/admin/models/adminUser.model.js");
const { writeAudit } = await import("../src/modules/admin/models/auditLog.model.js");

const stop = async (message, code = 1) => {
  console.error(`\n${message}\n`);
  await mongoose.disconnect().catch(() => {});
  process.exit(code);
};

const email = (process.argv[2] ?? "").trim().toLowerCase();
const name = (process.argv[3] ?? "").trim() || "Super Admin";
if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) await stop('Usage: node scripts/add-super-admin.js <email> "<name>"');

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY });
const write = rl._writeToOutput?.bind(rl);
let hidden = false;
rl._writeToOutput = (text) => {
  if (!hidden) write?.(text);
};
const answers = rl[Symbol.asyncIterator]();
const ask = async (question, { secret = false } = {}) => {
  process.stdout.write(question);
  hidden = secret;
  const { value, done } = await answers.next();
  hidden = false;
  if (secret) process.stdout.write("\n");
  if (done) await stop("Stopped. Nothing was changed.");
  return value;
};

await mongoose
  .connect(env.MONGO_URI, { serverSelectionTimeoutMS: 15_000 })
  .catch((err) => stop(`Could not reach the database: ${err.message}`));

const { host, name: db } = mongoose.connection;
const current = await AdminUser.find({ deletedAt: null }).select("email role active").sort({ createdAt: 1 }).lean();
console.log(`\nDatabase:  ${db} on ${host}`);
console.log(`Admins now: ${current.map((a) => `${a.email} (${a.role}${a.active ? "" : ", disabled"})`).join(", ") || "none"}`);
console.log(`To add:    ${email}, "${name}", Super Admin\n`);

const existing = await AdminUser.findOne({ email }).select("deletedAt").lean();
if (existing) {
  await stop(
    existing.deletedAt
      ? `${email} belonged to an admin who was deleted, and can't be used again. Choose another email. Nothing was changed.`
      : `${email} is already an admin. Nothing was changed.`,
  );
}

const password = await ask("Choose a password (at least 8 characters, not shown): ", { secret: true });
if (password.length < 8 || password.length > 128) await stop("The password must be 8 to 128 characters. Nothing was changed.");
if ((await ask("Type it again: ", { secret: true })) !== password) await stop("The two passwords differ. Nothing was changed.");
if ((await ask(`\nType ADD to add ${email} to ${db} on ${host}: `)).trim() !== "ADD") await stop("Not added. Nothing was changed.");

const admin = await AdminUser.create({
  name,
  email,
  role: "Super Admin",
  permissions: [],
  active: true,
  passwordHash: await argon2.hash(password),
  // Chosen by the admin themselves, so the panel does not ask them to change it.
  passwordSetAt: new Date(),
});
await writeAudit({
  action: "admin_user.create",
  resource: "admin_user",
  resourceId: admin._id,
  after: { name, email, role: "Super Admin" },
  meta: { source: "scripts/add-super-admin.js" },
});
rl.close();
await stop(`Added. ${email} can sign in to the admin panel now.`, 0);
