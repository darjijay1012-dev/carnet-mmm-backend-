import { ZodError, defaultErrorMap } from "zod";
import mongoose from "mongoose";
import multer from "multer";
import ApiError from "../../utils/ApiError.js";
import logger from "../../config/logger.js";
import { fromBodyParser } from "../../middlewares/error.middleware.js";

// Field names whose plain-English label isn't just the words split apart.
const LABELS = {
  mrp: "MRP",
  sku: "SKU",
  hsnCode: "HSN code",
  gstRate: "GST rate",
  imageUrl: "Image",
  ctaUrl: "CTA link",
  ctaText: "CTA text",
  expiresAt: "Expiry date",
  startsAt: "Start date",
  minOrderValue: "Minimum order value",
  maxDiscount: "Maximum discount",
  weightKg: "Weight",
  _: "Request",
};

/** "salePrice" → "Sale price", "items.0.productId" → "Product id". */
export const fieldLabel = (path = []) => {
  const key = [...path].reverse().find((p) => typeof p === "string") ?? "_";
  if (LABELS[key]) return LABELS[key];
  const words = key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
};

const isDefaultMessage = (issue) => {
  try {
    return issue.message === defaultErrorMap(issue, { defaultError: issue.message, data: undefined }).message;
  } catch {
    return false;
  }
};

/**
 * One readable sentence per Zod issue. Zod's defaults ("Required", "String
 * must contain at least 1 character(s)") don't say WHICH field, so the admin
 * showed a bare "Required" toast on a form whose fields were all filled in —
 * the missing key was one the form never sends. Messages a schema wrote itself
 * are kept as they are.
 */
export const describeIssue = (issue) => {
  if (!isDefaultMessage(issue)) return issue.message;
  const label = fieldLabel(issue.path);
  switch (issue.code) {
    case "invalid_type":
      if (issue.received === "undefined" || issue.received === "null") return `${label} is required`;
      if (issue.expected === "number") return `${label} must be a number`;
      if (issue.expected === "boolean") return `${label} must be on or off`;
      if (issue.expected === "date") return `${label} must be a valid date`;
      return `${label} must be ${issue.expected === "array" ? "a list" : `a ${issue.expected}`}`;
    case "too_small":
      if (issue.type === "string") {
        return Number(issue.minimum) <= 1 ? `${label} is required` : `${label} must be at least ${issue.minimum} characters`;
      }
      if (issue.type === "number") {
        if (Number(issue.minimum) === 0) return issue.inclusive ? `${label} can't be negative` : `${label} must be greater than 0`;
        return `${label} must be ${issue.inclusive ? "at least" : "more than"} ${issue.minimum}`;
      }
      if (issue.type === "array") return `${label} needs at least ${issue.minimum} item${issue.minimum === 1 ? "" : "s"}`;
      return `${label} is too small`;
    case "too_big":
      if (issue.type === "string") return `${label} must be ${issue.maximum} characters or fewer`;
      if (issue.type === "number") return `${label} must be ${issue.inclusive ? "at most" : "less than"} ${issue.maximum}`;
      if (issue.type === "array") return `${label} can have at most ${issue.maximum} items`;
      return `${label} is too big`;
    case "invalid_string":
      if (issue.validation === "url") return `${label} must be a valid link (https://…)`;
      if (issue.validation === "email") return `${label} must be a valid email address`;
      if (issue.validation === "datetime") return `${label} must be a valid date and time`;
      return `${label} is not in the right format`;
    case "invalid_enum_value":
      return `${label} must be one of: ${(issue.options ?? []).join(", ")}`;
    case "invalid_date":
      return `${label} must be a valid date`;
    case "not_finite":
      return `${label} must be a number`;
    case "unrecognized_keys":
      return `Unexpected field${issue.keys?.length === 1 ? "" : "s"}: ${(issue.keys ?? []).join(", ")}`;
    default:
      return `${label}: ${issue.message}`;
  }
};

const fromZod = (err) => {
  const issues = err.issues ?? [];
  const fields = {};
  for (const i of issues) {
    const path = i.path?.join(".") || "_";
    fields[path] ??= describeIssue(i);
  }
  return new ApiError(400, "VALIDATION_ERROR", issues[0] ? describeIssue(issues[0]) : "Invalid request", {
    field: issues[0]?.path?.join(".") || undefined,
    details: { fields },
  });
};

// multer rejects an oversize / extra file with its own error class, which used
// to fall through to a generic 500 "Something went wrong".
const fromMulter = (err) => {
  if (!(err instanceof multer.MulterError)) return null;
  if (err.code === "LIMIT_FILE_SIZE") {
    return new ApiError(413, "FILE_TOO_LARGE", "That file is too large. Images must be 5 MB or smaller.", {
      field: err.field ?? "file",
    });
  }
  if (err.code === "LIMIT_UNEXPECTED_FILE" || err.code === "LIMIT_FILE_COUNT") {
    return new ApiError(400, "VALIDATION_ERROR", "Upload one file at a time, in the \"file\" field.", {
      field: err.field ?? "file",
    });
  }
  return new ApiError(400, "VALIDATION_ERROR", `Upload failed: ${err.message}`, { field: err.field ?? "file" });
};

const fromMongoose = (err) => {
  if (err instanceof mongoose.Error.ValidationError) {
    const first = Object.values(err.errors)[0];
    return new ApiError(400, "VALIDATION_ERROR", first?.message ?? "Invalid data", { field: first?.path });
  }
  if (err instanceof mongoose.Error.CastError) {
    return new ApiError(400, "VALIDATION_ERROR", `Invalid ${err.path}`, { field: err.path });
  }
  if (err?.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0];
    return new ApiError(409, "CONFLICT", `${field} already exists`, { field });
  }
  return null;
};

/**
 * Admin-specific error handler. Produces the `{ success: false, error: { code, message, fields } }`
 * envelope from API_SPEC.md §1, instead of the mobile API's `{ error: {...}, requestId }` shape.
 */
export default function adminErrorHandler(err, req, res, _next) {
  let apiErr;
  if (err instanceof ApiError) apiErr = err;
  else if (err instanceof ZodError) apiErr = fromZod(err);
  else apiErr = fromMulter(err) ?? fromBodyParser(err) ?? fromMongoose(err);

  if (!apiErr) {
    logger.error({ err, reqId: req.id, path: req.originalUrl }, "Unhandled admin error");
    apiErr = ApiError.internal();
  } else if (apiErr.statusCode >= 500) {
    logger.error({ err, reqId: req.id, path: req.originalUrl }, "Admin server error");
  } else {
    logger.warn({ code: apiErr.code, reqId: req.id, path: req.originalUrl }, apiErr.message);
  }

  const body = {
    success: false,
    error: {
      code: apiErr.code,
      message: apiErr.message,
      ...(apiErr.field ? { field: apiErr.field } : {}),
      ...(apiErr.details ? { fields: apiErr.details.fields, ...apiErr.details } : {}),
    },
    requestId: req.id,
  };
  res.status(apiErr.statusCode).json(body);
}
