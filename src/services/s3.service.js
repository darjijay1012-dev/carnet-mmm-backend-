import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  DeleteObjectCommand,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import env from "../config/env.js";
import logger from "../config/logger.js";

let client = null;

const getClient = () => {
  if (client) return client;
  if (!env.AWS_ACCESS_KEY_ID || !env.AWS_SECRET_ACCESS_KEY) return null;
  client = new S3Client({
    region: env.AWS_REGION,
    credentials: {
      accessKeyId: env.AWS_ACCESS_KEY_ID,
      secretAccessKey: env.AWS_SECRET_ACCESS_KEY,
    },
    // R2 and other S3-compatible providers need a custom endpoint + path-style URLs.
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT, forcePathStyle: true } : {}),
    // Newer SDK versions add an x-amz-checksum-* param to presigned URLs by
    // default, which the browser's raw PUT won't satisfy and breaks the
    // signature. Only compute checksums when a request explicitly needs one.
    requestChecksumCalculation: "WHEN_REQUIRED",
  });
  return client;
};

/** True when public uploads can actually reach a bucket. */
export const isStorageConfigured = () =>
  Boolean(env.AWS_ACCESS_KEY_ID && env.AWS_SECRET_ACCESS_KEY && env.S3_BUCKET);

let warnedNoCdn = false;
const publicUrlFor = (key) => {
  if (env.CDN_BASE_URL) return `${env.CDN_BASE_URL.replace(/\/$/, "")}/${key}`;
  if (env.S3_ENDPOINT) {
    // S3-compatible store (R2, MinIO…): the amazonaws.com host below doesn't
    // exist for it. Path-style under the endpoint is the closest real URL, but
    // stores like R2 only serve public reads from their public domain, so set
    // CDN_BASE_URL to that.
    if (!warnedNoCdn) {
      warnedNoCdn = true;
      logger.warn("S3_ENDPOINT is set without CDN_BASE_URL; image URLs may not be publicly readable");
    }
    return `${env.S3_ENDPOINT.replace(/\/$/, "")}/${env.S3_BUCKET}/${key}`;
  }
  return `https://${env.S3_BUCKET}.s3.${env.AWS_REGION}.amazonaws.com/${key}`;
};

export const uploadBuffer = async ({ key, body, contentType }) => {
  const s3 = getClient();
  if (!s3 || !env.S3_BUCKET) {
    logger.warn({ key }, "S3 not configured; returning fake URL");
    return { key, url: `https://example.invalid/${key}` };
  }
  await s3.send(
    new PutObjectCommand({
      Bucket: env.S3_BUCKET,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: "public, max-age=31536000, immutable",
    }),
  );
  return { key, url: publicUrlFor(key) };
};

export const deleteObject = async (key) => {
  const s3 = getClient();
  if (!s3 || !env.S3_BUCKET) return;
  await s3.send(new DeleteObjectCommand({ Bucket: env.S3_BUCKET, Key: key }));
};

export const presignPut = async ({ key, contentType, expiresIn = 600 }) => {
  const s3 = getClient();
  if (!s3 || !env.S3_BUCKET) {
    return {
      uploadUrl: `https://example.invalid/${key}?fake=1`,
      method: "PUT",
      headers: { "Content-Type": contentType },
      fileKey: key,
      publicUrl: publicUrlFor(key),
      expiresIn,
    };
  }
  const cmd = new PutObjectCommand({
    Bucket: env.S3_BUCKET,
    Key: key,
    ContentType: contentType,
  });
  const uploadUrl = await getSignedUrl(s3, cmd, { expiresIn });
  return {
    uploadUrl,
    method: "PUT",
    headers: { "Content-Type": contentType },
    fileKey: key,
    publicUrl: publicUrlFor(key),
    expiresIn,
  };
};

export { publicUrlFor };

// ---------------------------------------------------------------------------
// Private bucket
//
// Everything above degrades gracefully when credentials are absent: it logs,
// returns a fake URL, and lets the caller carry on. That is the right trade for
// product images — a broken thumbnail in dev is not worth a crash.
//
// It is the wrong trade for invoices. A fake key would be persisted alongside
// `generated: true`, permanently marking the order as invoiced with nothing
// behind it, and the only way to notice is a customer reporting a dead download.
// The helpers below therefore throw instead of degrading.
// ---------------------------------------------------------------------------

/** Resolve the S3 client, or throw. Never returns null. */
const requireClient = () => {
  const s3 = getClient();
  if (!s3) {
    throw new Error(
      "S3 client unavailable: AWS_ACCESS_KEY_ID / AWS_SECRET_ACCESS_KEY are not set",
    );
  }
  return s3;
};

/** Resolve the private bucket name, or throw. */
const requirePrivateBucket = () => {
  if (!env.S3_BUCKET_PRIVATE) {
    throw new Error("S3_BUCKET_PRIVATE is not configured");
  }
  return env.S3_BUCKET_PRIVATE;
};

/**
 * Upload to the private bucket. Unlike `uploadBuffer`, this sets a no-store
 * cache policy — the public immutable policy used for product images must never
 * be applied to a document containing customer PII.
 *
 * Returns the object key only. There is deliberately no URL: access goes through
 * `presignGet`, which mints a fresh short-lived URL per request.
 */
export const uploadPrivateBuffer = async ({ key, body, contentType }) => {
  const s3 = requireClient();
  const Bucket = requirePrivateBucket();
  await s3.send(
    new PutObjectCommand({
      Bucket,
      Key: key,
      Body: body,
      ContentType: contentType,
      CacheControl: "private, no-store",
    }),
  );
  return { key, bucket: Bucket };
};

/**
 * Presign a GET against the private bucket.
 *
 * @param {string}  key
 * @param {number}  [expiresIn=600]       Seconds. Keep short — the URL is a bearer token.
 * @param {string}  [downloadFilename]    When set, forces a download with this filename.
 */
export const presignGet = async ({ key, expiresIn = 600, downloadFilename }) => {
  const s3 = requireClient();
  const Bucket = requirePrivateBucket();
  const cmd = new GetObjectCommand({
    Bucket,
    Key: key,
    ...(downloadFilename
      ? { ResponseContentDisposition: `attachment; filename="${downloadFilename}"` }
      : {}),
  });
  return getSignedUrl(s3, cmd, { expiresIn });
};

/** Fetch a private object's bytes as a Buffer. Used to stream invoices inline. */
export const getPrivateObjectBuffer = async (key) => {
  const s3 = requireClient();
  const Bucket = requirePrivateBucket();
  const res = await s3.send(new GetObjectCommand({ Bucket, Key: key }));
  return Buffer.from(await res.Body.transformToByteArray());
};
