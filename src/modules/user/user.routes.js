import { Router } from "express";
import validate from "../../middlewares/validate.middleware.js";
import { requireAuth } from "../../middlewares/auth.middleware.js";
import { imageUpload } from "../../middlewares/upload.middleware.js";
import * as ctl from "./user.controller.js";
import {
  changePhoneSchema,
  notificationPrefsSchema,
  pushTokenSchema,
  setupProfileSchema,
  updateProfileSchema,
} from "./user.validation.js";

const router = Router();

router.use(requireAuth);

router.get("/me", ctl.getMe);
router.put("/me", validate({ body: setupProfileSchema }), ctl.setupMe);
router.patch("/me", validate({ body: updateProfileSchema }), ctl.updateMe);

router.post("/me/change-phone", validate({ body: changePhoneSchema }), ctl.changePhone);

router.post("/me/avatar", imageUpload({ maxSize: 4 * 1024 * 1024 }).single("file"), ctl.uploadAvatar);

router.post("/me/push-tokens", validate({ body: pushTokenSchema }), ctl.addPushToken);
router.delete("/me/push-tokens/:token", ctl.removePushToken);

router.get("/me/notification-preferences", ctl.getPrefs);
router.patch(
  "/me/notification-preferences",
  validate({ body: notificationPrefsSchema }),
  ctl.updatePrefs,
);

export default router;
