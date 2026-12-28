import { Router } from "express";
import multer from "multer";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./products.controller.js";
import { backdropsSchema, bulkPatchSchema, createProductSchema, listProductsSchema, updateProductSchema } from "./products.validation.js";

const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const router = Router();
router.use(requireAdmin);

router.get("/low-stock", requirePerms("products:read"), ctl.lowStock);
router.get("/own-choices", requirePerms("products:read"), ctl.ownChoices);
router.get("/", requirePerms("products:read"), validate({ query: listProductsSchema }), ctl.list);
router.post("/", requirePerms("products:write"), validate({ body: createProductSchema }), ctl.create);
// CSV import and export in the same format. /import/check only checks the
// file (nothing saved or downloaded); it is its own path so an older server,
// which doesn't have it, answers 404 instead of importing for real.
router.post("/import/check", requirePerms("products:write"), csvUpload.single("file"), ctl.checkCsv);
router.post("/import", requirePerms("products:write"), csvUpload.single("file"), ctl.importCsv);
router.post("/export", requirePerms("products:read"), validate({ body: listProductsSchema }), ctl.exportCsv);
router.patch("/backdrops", requirePerms("products:write"), validate({ body: backdropsSchema }), ctl.backdrops);
router.patch("/bulk", requirePerms("products:write"), validate({ body: bulkPatchSchema }), ctl.bulk);
router.get("/:id", requirePerms("products:read"), ctl.detail);
// The photo itself, through this server: the picture storage does not let a
// web page read the colours of an image, which is how a background is suggested.
router.get("/:id/photo", requirePerms("products:read"), ctl.photo);
router.patch("/:id", requirePerms("products:write"), validate({ body: updateProductSchema }), ctl.update);
router.delete("/:id", requirePerms("products:delete"), ctl.remove);
router.post("/:id/duplicate", requirePerms("products:write"), ctl.duplicate);

export default router;
