import ApiError from "../utils/ApiError.js";

export default function notFound(req, _res, next) {
  next(ApiError.notFound("ROUTE_NOT_FOUND", `No route for ${req.method} ${req.originalUrl}`));
}
