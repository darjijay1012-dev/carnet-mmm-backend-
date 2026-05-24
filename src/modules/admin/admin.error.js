import { ZodError } from "zod";
import mongoose from "mongoose";
import ApiError from "../../utils/ApiError.js";
import logger from "../../config/logger.js";

const fromZod = (err) => {
  const issues = err.issues ?? [];
  const fields = {};
  for (const i of issues) {
    const path = i.path?.join(".") || "_";
    fields[path] = i.message;
  }
  return new ApiError(400, "VALIDATION_ERROR", issues[0]?.message ?? "Invalid request", {
    field: issues[0]?.path?.join(".") || undefined,
    details: { fields },
  });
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
  else apiErr = fromMongoose(err);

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
