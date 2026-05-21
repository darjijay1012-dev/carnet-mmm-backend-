/**
 * Wraps an async route handler so rejected promises forward to the error middleware.
 * Express 5 supports async handlers natively, but this keeps the surface explicit
 * and lets us pass a hint for the global error handler.
 */
const asyncHandler = (fn) => (req, res, next) => {
  Promise.resolve(fn(req, res, next)).catch(next);
};

export default asyncHandler;
