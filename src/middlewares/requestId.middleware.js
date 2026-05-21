import { newRequestId } from "../utils/ids.js";

/**
 * Attach a stable request id to every request. Honors an existing X-Request-Id
 * header from upstream (load balancer / API gateway) so traces stay aligned.
 */
export default function requestId(req, res, next) {
  const incoming = req.header("x-request-id");
  const id = incoming && incoming.length <= 64 ? incoming : newRequestId();
  req.id = id;
  res.setHeader("x-request-id", id);
  next();
}
