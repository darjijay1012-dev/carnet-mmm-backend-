import { Router } from "express";
import multer from "multer";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./inventory.controller.js";
import { adjustStockSchema, listSchema, restockRequestSchema, setStockSchema } from "./inventory.validation.js";

const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const router = Router();
router.use(requireAdmin);

router.get("/summary", requirePerms("inventory:read"), ctl.summary);
router.get("/", requirePerms("inventory:read"), validate({ query: listSchema }), ctl.list);
router.post("/import", requirePerms("inventory:write"), csvUpload.single("file"), ctl.importCsv);
router.post("/export", requirePerms("inventory:read"), validate({ body: listSchema }), ctl.exportCsv);
router.patch("/:productId/stock", requirePerms("inventory:write"), validate({ body: setStockSchema }), ctl.setStock);
router.patch("/:productId/adjust", requirePerms("inventory:write"), validate({ body: adjustStockSchema }), ctl.adjust);
router.post("/:productId/restock-request", requirePerms("inventory:write"), validate({ body: restockRequestSchema }), ctl.restockRequest);

export default router;
