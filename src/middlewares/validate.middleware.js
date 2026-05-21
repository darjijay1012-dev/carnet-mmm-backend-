/**
 * Zod-driven request validation. Pass an object with optional `body`, `query`,
 * `params` schemas; parsed values replace the originals so handlers always read
 * clean, typed data.
 */
const validate = (schemas) => (req, _res, next) => {
  try {
    if (schemas.body) req.body = schemas.body.parse(req.body ?? {});
    if (schemas.query) {
      const parsed = schemas.query.parse(req.query ?? {});
      // Express 5: req.query is a getter on a null-prototype object; just attach parsed values.
      req.validatedQuery = parsed;
    }
    if (schemas.params) req.params = schemas.params.parse(req.params ?? {});
    next();
  } catch (err) {
    next(err);
  }
};

export default validate;
