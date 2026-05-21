/**
 * Application error with a stable error code, HTTP status, and optional field/details.
 * Throw these from services/controllers; the global error middleware shapes them into
 * the documented error envelope.
 */
export default class ApiError extends Error {
  constructor(statusCode, code, message, { field, details, cause } = {}) {
    super(message);
    this.name = "ApiError";
    this.statusCode = statusCode;
    this.code = code;
    this.field = field;
    this.details = details;
    this.cause = cause;
    this.isOperational = true;
    Error.captureStackTrace?.(this, this.constructor);
  }

  static badRequest(code, message, opts) {
    return new ApiError(400, code, message, opts);
  }
  static unauthorized(code = "UNAUTHORIZED", message = "Authentication required", opts) {
    return new ApiError(401, code, message, opts);
  }
  static forbidden(code = "FORBIDDEN", message = "Not allowed", opts) {
    return new ApiError(403, code, message, opts);
  }
  static notFound(code = "NOT_FOUND", message = "Resource not found", opts) {
    return new ApiError(404, code, message, opts);
  }
  static conflict(code, message, opts) {
    return new ApiError(409, code, message, opts);
  }
  static gone(code, message, opts) {
    return new ApiError(410, code, message, opts);
  }
  static tooMany(code = "RATE_LIMITED", message = "Too many requests", opts) {
    return new ApiError(429, code, message, opts);
  }
  static internal(code = "INTERNAL_ERROR", message = "Something went wrong", opts) {
    return new ApiError(500, code, message, opts);
  }
  static badGateway(code = "BAD_GATEWAY", message = "Upstream service error", opts) {
    return new ApiError(502, code, message, opts);
  }
}
