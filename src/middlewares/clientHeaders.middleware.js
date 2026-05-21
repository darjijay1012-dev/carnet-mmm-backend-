/**
 * Captures the documented mobile-client headers so analytics + abuse heuristics
 * can read them off the request without re-parsing. None of these are required —
 * we don't reject requests if absent.
 */
export default function clientHeaders(req, _res, next) {
  req.client = {
    appVersion: req.header("x-app-version") || null,
    platform: req.header("x-platform") || null,
    deviceId: req.header("x-device-id") || null,
    language: req.header("accept-language") || "en-IN",
  };
  next();
}
