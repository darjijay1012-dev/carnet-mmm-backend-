import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import * as ctl from "./address.controller.js";
import {
  addressBodySchema,
  addressUpdateSchema,
  pincodeParamSchema,
  reverseGeocodeSchema,
} from "./address.validation.js";

const router = Router();

// Public endpoint — keep above the auth gate
router.get(
  "/pincode/:pincode/serviceability",
  validate({ params: pincodeParamSchema }),
  ctl.serviceability,
);

router.use(requireAuth);

router.get("/reverse-geocode", validate({ query: reverseGeocodeSchema }), ctl.reverseGeocode);
router.get("/", ctl.list);
router.post("/", validate({ body: addressBodySchema }), ctl.create);
router.put("/:id", validate({ body: addressUpdateSchema }), ctl.update);
router.delete("/:id", ctl.remove);
router.post("/:id/set-default", ctl.setDefault);

export default router;
