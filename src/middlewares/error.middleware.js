import { ZodError } from "zod";
import mongoose from "mongoose";
import ApiError from "../utils/ApiError.js";
import logger from "../config/logger.js";
import { isProd } from "../config/env.js";

const fromZod = (err) => {
  const first = err.issues?.[0];
  return new ApiError(400, "VALIDATION_ERROR", first?.message ?? "Invalid request", {
    field: first?.path?.join(".") || undefined,
    details: { issues: err.issues },
  });
};

const fromMongoose = (err) => {
  if (err instanceof mongoose.Error.ValidationError) {
    const first = Object.values(err.errors)[0];
    return new ApiError(400, "VALIDATION_ERROR", first?.message ?? "Invalid data", {
      field: first?.path,
    });
  }
  if (err instanceof mongoose.Error.CastError) {
    return new ApiError(400, "INVALID_ID", `Invalid ${err.path}`, { field: err.path });
  }
  if (err?.code === 11000) {
    const field = Object.keys(err.keyValue || {})[0];
    return new ApiError(409, "DUPLICATE_KEY", `${field} already exists`, { field });
  }
  return null;
};

// express.json() / urlencoded() errors carry `type` and `status`; without this
// an oversized or malformed body surfaced as a 500 "Something went wrong".
export const fromBodyParser = (err) => {
  if (err?.type === "entity.too.large") {
    return new ApiError(413, "PAYLOAD_TOO_LARGE", "The request is too large. Upload images as files instead of embedding them.");
  }
  if (err?.type === "entity.parse.failed") {
    return new ApiError(400, "INVALID_JSON", "The request body is not valid JSON");
  }
  return null;
};

export default function errorHandler(err, req, res, _next) {
  let apiErr;

  if (err instanceof ApiError) {
    apiErr = err;
  } else if (err instanceof ZodError) {
    apiErr = fromZod(err);
  } else {
    apiErr = fromBodyParser(err) ?? fromMongoose(err);
  }

  if (!apiErr) {
    logger.error({ err, reqId: req.id, path: req.originalUrl }, "Unhandled error");
    apiErr = ApiError.internal();
  } else if (apiErr.statusCode >= 500) {
    logger.error({ err, reqId: req.id, path: req.originalUrl }, "Server error");
  } else {
    logger.warn({ code: apiErr.code, reqId: req.id, path: req.originalUrl }, apiErr.message);
  }

  const body = {
    error: {
      code: apiErr.code,
      message: apiErr.message,
      ...(apiErr.field ? { field: apiErr.field } : {}),
      ...(apiErr.details ? { details: apiErr.details } : {}),
      ...(!isProd && apiErr.statusCode >= 500 ? { stack: apiErr.stack } : {}),
    },
    requestId: req.id,
  };

  res.status(apiErr.statusCode).json(body);
}
