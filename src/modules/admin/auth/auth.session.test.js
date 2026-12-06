import test from "node:test";
import assert from "node:assert/strict";
import argon2 from "argon2";

import env from "../../../config/env.js";
import { verifyToken } from "../../../utils/jwt.js";
import AdminUser from "../models/adminUser.model.js";
import RefreshToken from "../../auth/refreshToken.model.js";
import * as svc from "./auth.service.js";

/**
 * "After signing in, the admin must stay logged in for 2 days."
 * Model calls are stubbed in memory — no database needed. JWT signing and
 * argon2 are real.
 */

const TWO_DAYS = 172800;
const rows = new Map(); // jti -> refresh row
let admin;

test.before(async () => {
  admin = {
    _id: "adm_test_1",
    name: "Test Admin",
    email: "admin@test.local",
    role: "Super Admin",
    active: true,
    deletedAt: null,
    passwordSetAt: new Date(),
    passwordHash: await argon2.hash("secret-pass-1"),
    save: async () => {},
  };
  AdminUser.findActiveByEmail = async (email) => (email === admin.email ? admin : null);
  AdminUser.findById = async (id) => (id === admin._id ? admin : null);
  RefreshToken.create = async (doc) => {
    const row = { ...doc, revokedAt: null, replacedBy: null, save: async () => {} };
    rows.set(doc.jti, row);
    return row;
  };
  RefreshToken.findOne = async ({ jti }) => rows.get(jti) ?? null;
  RefreshToken.updateMany = async () => ({});
});

const login = () => svc.login({ email: admin.email, password: "secret-pass-1" });

test("TC-ADM-SES-01 default admin session length is 2 days", () => {
  assert.equal(env.ADMIN_SESSION_TTL, TWO_DAYS);
});

test("TC-ADM-SES-02 login issues a refresh token valid for 2 days", async () => {
  const { tokens } = await login();
  assert.equal(tokens.refreshExpiresIn, TWO_DAYS);
  const claims = await verifyToken(tokens.refreshToken, "refresh");
  const lifetime = claims.exp - claims.iat;
  assert.ok(Math.abs(lifetime - TWO_DAYS) <= 1, `refresh JWT lives ${lifetime}s`);
  const row = rows.get(claims.jti);
  const rowSec = (row.expiresAt.getTime() - Date.now()) / 1000;
  assert.ok(Math.abs(rowSec - TWO_DAYS) < 5, "stored row expires in 2 days");
});

test("TC-ADM-SES-03 access token stays short-lived (renewed in background)", async () => {
  const { tokens } = await login();
  assert.equal(tokens.accessExpiresIn, env.JWT_ACCESS_TTL);
});

test("TC-ADM-SES-04 refresh keeps the ORIGINAL 2-day deadline (no endless session)", async () => {
  const { tokens } = await login();
  const first = await verifyToken(tokens.refreshToken, "refresh");
  // Pretend half the session has passed.
  const row = rows.get(first.jti);
  row.expiresAt = new Date(Date.now() + 86400 * 1000);

  const next = await svc.refresh({ refreshToken: tokens.refreshToken });
  assert.ok(next.accessToken);
  assert.ok(Math.abs(next.refreshExpiresIn - 86400) <= 2, `got ${next.refreshExpiresIn}`);
  const claims = await verifyToken(next.refreshToken, "refresh");
  assert.ok(Math.abs(rows.get(claims.jti).expiresAt.getTime() - row.expiresAt.getTime()) < 3000);
});

test("TC-ADM-SES-05 refresh works repeatedly within the session (stays signed in)", async () => {
  let { tokens } = await login();
  let rt = tokens.refreshToken;
  for (let i = 0; i < 5; i++) {
    const next = await svc.refresh({ refreshToken: rt });
    assert.ok(next.accessToken, `refresh #${i + 1}`);
    rt = next.refreshToken;
  }
});

test("TC-ADM-SES-06 once the 2 days are up, refresh is refused", async () => {
  const { tokens } = await login();
  const claims = await verifyToken(tokens.refreshToken, "refresh");
  rows.get(claims.jti).expiresAt = new Date(Date.now() - 1000);
  await assert.rejects(svc.refresh({ refreshToken: tokens.refreshToken }), (e) => {
    assert.equal(e.statusCode ?? e.status, 401);
    assert.equal(e.code, "SESSION_EXPIRED");
    return true;
  });
});

test("TC-ADM-SES-07 a used (rotated) refresh token is refused", async () => {
  const { tokens } = await login();
  await svc.refresh({ refreshToken: tokens.refreshToken });
  await assert.rejects(svc.refresh({ refreshToken: tokens.refreshToken }), (e) => e.code === "INVALID_REFRESH");
});

test("TC-ADM-SES-08 wrong password still refused", async () => {
  await assert.rejects(svc.login({ email: admin.email, password: "nope-nope" }), (e) => e.code === "INVALID_CREDENTIALS");
});
