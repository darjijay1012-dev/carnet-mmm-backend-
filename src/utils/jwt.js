import { SignJWT, jwtVerify, importPKCS8, importSPKI } from "jose";
import { randomUUID, createHash } from "node:crypto";
import env from "../config/env.js";
import ApiError from "./ApiError.js";

const enc = new TextEncoder();

let privateKey = null;
let publicKey = null;
let alg = "HS256";
let secret = null;

async function getSigningKey() {
  if (privateKey) return privateKey;
  if (env.JWT_PRIVATE_KEY) {
    const pem = env.JWT_PRIVATE_KEY.replace(/\\n/g, "\n");
    privateKey = await importPKCS8(pem, "RS256");
    alg = "RS256";
    return privateKey;
  }
  alg = "HS256";
  secret = enc.encode(env.JWT_SECRET);
  return secret;
}

async function getVerifyKey() {
  if (publicKey) return publicKey;
  if (env.JWT_PUBLIC_KEY) {
    const pem = env.JWT_PUBLIC_KEY.replace(/\\n/g, "\n");
    publicKey = await importSPKI(pem, "RS256");
    alg = "RS256";
    return publicKey;
  }
  alg = "HS256";
  secret = enc.encode(env.JWT_SECRET);
  return secret;
}

const baseClaims = (sub, extra = {}) => ({
  sub,
  jti: randomUUID(),
  ...extra,
});

export async function signAccessToken(userId, claims = {}) {
  const key = await getSigningKey();
  const payload = baseClaims(userId, { ...claims, type: "access" });
  const token = await new SignJWT(payload)
    .setProtectedHeader({ alg })
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${env.JWT_ACCESS_TTL}s`)
    .sign(key);
  return { token, jti: payload.jti, expiresIn: env.JWT_ACCESS_TTL };
}

export async function signRefreshToken(userId, ttlSec = env.JWT_REFRESH_TTL) {
  const key = await getSigningKey();
  const ttl = Math.max(1, Math.floor(ttlSec));
  const payload = baseClaims(userId, { type: "refresh" });
  const token = await new SignJWT(payload)
    .setProtectedHeader({ alg })
    .setIssuer(env.JWT_ISSUER)
    .setAudience(env.JWT_AUDIENCE)
    .setIssuedAt()
    .setExpirationTime(`${ttl}s`)
    .sign(key);
  return { token, jti: payload.jti, expiresIn: ttl };
}

export async function verifyToken(token, expectedType) {
  try {
    const key = await getVerifyKey();
    const { payload } = await jwtVerify(token, key, {
      issuer: env.JWT_ISSUER,
      audience: env.JWT_AUDIENCE,
    });
    if (expectedType && payload.type !== expectedType) {
      throw ApiError.unauthorized("INVALID_TOKEN", "Token type mismatch");
    }
    return payload;
  } catch (err) {
    if (err instanceof ApiError) throw err;
    const code = err?.code === "ERR_JWT_EXPIRED" ? "TOKEN_EXPIRED" : "INVALID_TOKEN";
    throw ApiError.unauthorized(code, "Invalid or expired token");
  }
}

/**
 * `refreshTtlSec` overrides JWT_REFRESH_TTL for this pair — admin sessions use
 * it to run on their own fixed lifetime (ADMIN_SESSION_TTL).
 */
export async function issueTokenPair(userId, claims = {}, { refreshTtlSec } = {}) {
  const [access, refresh] = await Promise.all([
    signAccessToken(userId, claims),
    signRefreshToken(userId, refreshTtlSec),
  ]);
  return {
    accessToken: access.token,
    refreshToken: refresh.token,
    accessExpiresIn: access.expiresIn,
    refreshExpiresIn: refresh.expiresIn,
    refreshJti: refresh.jti,
    accessJti: access.jti,
  };
}

export const hashToken = (token) =>
  createHash("sha256").update(token).digest("hex");
