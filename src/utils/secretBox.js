import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";
import env from "../config/env.js";

/**
 * Encrypt small secrets (integration passwords) before they are stored in the
 * Settings document. AES-256-GCM, keyed from JWT_SECRET, so a database dump
 * alone does not reveal them.
 *
 * Rotating JWT_SECRET makes stored secrets unreadable: `open()` then returns
 * null and the admin is asked to re-enter the password.
 */
const key = () => createHash("sha256").update(`${env.JWT_SECRET}:settings-secret-box`).digest();

export const seal = (plain) => {
  if (!plain) return null;
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key(), iv);
  const data = Buffer.concat([cipher.update(String(plain), "utf8"), cipher.final()]);
  return `v1:${iv.toString("base64")}:${cipher.getAuthTag().toString("base64")}:${data.toString("base64")}`;
};

export const open = (sealed) => {
  if (!sealed || typeof sealed !== "string" || !sealed.startsWith("v1:")) return null;
  try {
    const [, iv, tag, data] = sealed.split(":");
    const decipher = createDecipheriv("aes-256-gcm", key(), Buffer.from(iv, "base64"));
    decipher.setAuthTag(Buffer.from(tag, "base64"));
    return Buffer.concat([decipher.update(Buffer.from(data, "base64")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
};

export default { seal, open };
