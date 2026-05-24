import { Router } from "express";
import multer from "multer";
import validate from "../../../middlewares/validate.middleware.js";
import { requireAdmin, requirePerms } from "../admin.middleware.js";
import * as ctl from "./categories.controller.js";
import {
  createCategorySchema,
  createSubcategorySchema,
  reorderSchema,
  toggleSchema,
  updateCategorySchema,
  updateSubcategorySchema,
} from "./categories.validation.js";

const csvUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024 } });

const router = Router();
router.use(requireAdmin);

router.get("/", requirePerms("categories:read"), ctl.list);
router.post("/", requirePerms("categories:write"), validate({ body: createCategorySchema }), ctl.create);
router.patch("/reorder", requirePerms("categories:write"), validate({ body: reorderSchema }), ctl.reorder);
router.post("/import", requirePerms("categories:write"), csvUpload.single("file"), ctl.importCsv);

router.post("/:categoryId/subcategories", requirePerms("categories:write"), validate({ body: createSubcategorySchema }), ctl.addSubcategory);
router.patch("/:categoryId/subcategories/:id/toggle", requirePerms("categories:write"), validate({ body: toggleSchema }), ctl.toggleSubcategory);
router.patch("/:categoryId/subcategories/:id", requirePerms("categories:write"), validate({ body: updateSubcategorySchema }), ctl.updateSubcategory);
router.delete("/:categoryId/subcategories/:id", requirePerms("categories:write"), ctl.removeSubcategory);

router.patch("/:id/toggle", requirePerms("categories:write"), validate({ body: toggleSchema }), ctl.toggle);
router.patch("/:id", requirePerms("categories:write"), validate({ body: updateCategorySchema }), ctl.update);
router.delete("/:id", requirePerms("categories:write"), ctl.remove);

export default router;
