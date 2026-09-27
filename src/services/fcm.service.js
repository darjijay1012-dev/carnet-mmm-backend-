import { readFileSync } from "node:fs";
import admin from "firebase-admin";
import env from "../config/env.js";
import logger from "../config/logger.js";

/**
 * Firebase Cloud Messaging delivery.
 *
 * Initialised lazily from FCM_SERVICE_ACCOUNT_JSON, which may be either:
 *   - a stringified service-account JSON, or
 *   - a filesystem path to the service-account JSON file.
 *
 * If the env var is missing or cannot be parsed, push is disabled (the rest of
 * the app keeps working) and a warning is logged once.
 */
let app = null;
let initFailed = false;

const loadCredentials = () => {
  const raw = (env.FCM_SERVICE_ACCOUNT_JSON ?? "").trim();
  if (!raw) return null;
  const text = raw.startsWith("{") ? raw : readFileSync(raw, "utf8");
  return JSON.parse(text);
};

const init = () => {
  if (app) return app;
  if (initFailed) return null;

  if (!env.FCM_SERVICE_ACCOUNT_JSON) {
    logger.warn(
      "FCM_SERVICE_ACCOUNT_JSON not set — push notifications disabled.",
    );
    initFailed = true;
    return null;
  }

  let credentials;
  try {
    credentials = loadCredentials();
  } catch (err) {
    logger.error(
      { err },
      "Could not read/parse FCM_SERVICE_ACCOUNT_JSON — push disabled.",
    );
    initFailed = true;
    return null;
  }

  try {
    app = admin.apps.length
      ? admin.app()
      : admin.initializeApp({ credential: admin.credential.cert(credentials) });
    logger.info("Firebase Admin initialised for FCM push.");
    return app;
  } catch (err) {
    logger.error(
      { err },
      "Firebase Admin initialisation failed — push disabled.",
    );
    initFailed = true;
    return null;
  }
};

export const isPushConfigured = () =>
  Boolean(env.FCM_SERVICE_ACCOUNT_JSON) && !initFailed;

const chunk = (arr, size) => {
  const out = [];
  for (let i = 0; i < arr.length; i += size) out.push(arr.slice(i, i + size));
  return out;
};

/**
 * Send one notification to many device tokens. Returns the aggregate
 * success/failure counts. Never throws — failures are logged and counted so a
 * push problem can't break the calling request.
 */
export const sendPush = async (
  tokens,
  { title, body, data, imageUrl } = {},
) => {
  const list = [
    ...new Set((Array.isArray(tokens) ? tokens : [tokens]).filter(Boolean)),
  ];
  if (list.length === 0) {
    return {
      successCount: 0,
      failureCount: 0,
      skipped: true,
      reason: "no_device_tokens",
    };
  }

  const a = init();
  if (!a) {
    return {
      successCount: 0,
      failureCount: 0,
      skipped: true,
      reason: "fcm_unavailable",
    };
  }

  const messaging = admin.messaging(a);
  const stringData = data
    ? Object.fromEntries(Object.entries(data).map(([k, v]) => [k, String(v)]))
    : undefined;

  let successCount = 0;
  let failureCount = 0;
  const failureCodes = new Set();

  // FCM multicast accepts at most 500 tokens per call.
  for (const batch of chunk(list, 500)) {
    try {
      const res = await messaging.sendEachForMulticast({
        tokens: batch,
        notification: { title, body, ...(imageUrl ? { imageUrl } : {}) },
        ...(stringData ? { data: stringData } : {}),
      });
      successCount += res.successCount;
      failureCount += res.failureCount;
      for (const response of res.responses) {
        if (!response.success && response.error?.code)
          failureCodes.add(response.error.code);
      }
    } catch (err) {
      logger.error({ err }, "FCM multicast send failed for a batch.");
      failureCount += batch.length;
      if (err?.code) failureCodes.add(err.code);
    }
  }

  return {
    successCount,
    failureCount,
    skipped: false,
    failureCodes: [...failureCodes],
  };
};
