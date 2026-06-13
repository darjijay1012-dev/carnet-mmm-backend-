import { SignJWT } from "jose";
import { connectDatabase, disconnectDatabase } from "../src/config/database.js";
import AdminUser from "../src/modules/admin/models/adminUser.model.js";
import env from "../src/config/env.js";

await connectDatabase();
const admin = await AdminUser.findOne({ role: "Super Admin", deletedAt: null }).lean();
if (!admin) {
  console.error("No super admin found");
  process.exit(1);
}

const enc = new TextEncoder();
const token = await new SignJWT({ sub: String(admin._id), kind: "admin", type: "access" })
  .setProtectedHeader({ alg: "HS256" })
  .setIssuer(env.JWT_ISSUER)
  .setAudience(env.JWT_AUDIENCE)
  .setIssuedAt()
  .setExpirationTime("900s")
  .sign(enc.encode(env.JWT_SECRET));

console.log(token);
await disconnectDatabase();
process.exit(0);
