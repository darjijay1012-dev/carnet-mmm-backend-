import { Router } from "express";
import multer from "multer";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./zones.controller.js";
import { createSchema, lookupSchema, updateSchema } from "./zones.validation.js";

const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const router = Router();
router.use(requireAdmin);

router.get("/lookup", requirePerms("zones:read"), validate({ query: lookupSchema }), ctl.lookup);
router.get("/", requirePerms("zones:read"), ctl.list);
router.post("/", requirePerms("zones:write"), validate({ body: createSchema }), ctl.create);
router.post("/import-pincodes", requirePerms("zones:write"), csvUpload.single("file"), ctl.importPincodes);
router.patch("/:id", requirePerms("zones:write"), validate({ body: updateSchema }), ctl.update);
router.delete("/:id", requirePerms("zones:write"), ctl.remove);

export default router;
