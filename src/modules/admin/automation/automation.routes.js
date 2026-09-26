import { Router } from "express";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requireSuperAdmin } from "../admin.middleware.js";
import * as ctl from "./automation.controller.js";
import { listRunsSchema, updateJobSchema } from "./automation.validation.js";

const router = Router();

// Super Admin only, at the route layer as well as in the UI. These endpoints
// can push a message to every customer at once ("Run now") and can silence the
// operational alerts the rest of the panel depends on — not something a
// scoped sub-admin should reach.
router.use(requireAdmin, requireSuperAdmin);

router.get("/jobs", ctl.listJobs);
router.patch("/jobs/:key", validate({ body: updateJobSchema }), ctl.updateJob);
router.post("/jobs/:key/run", ctl.runJob);
router.get("/runs", validate({ query: listRunsSchema }), ctl.listRuns);

export default router;
