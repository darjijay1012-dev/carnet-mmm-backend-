import {
  S3Client,
  PutObjectCommand,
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

const publicUrlFor = (key) =>
  env.CDN_BASE_URL
    ? `${env.CDN_BASE_URL.replace(/\/$/, "")}/${key}`
    : `https://${env.S3_BUCKET}.s3.${env.AWS_REGION}.amazonaws.com/${key}`;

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
