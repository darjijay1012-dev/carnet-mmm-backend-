import { Router } from "express";

import authRoutes from "../modules/auth/auth.routes.js";
import userRoutes from "../modules/user/user.routes.js";
import addressRoutes from "../modules/address/address.routes.js";
import categoryRoutes from "../modules/category/category.routes.js";
import productRoutes from "../modules/product/product.routes.js";
import reviewRoutes from "../modules/review/review.routes.js";
import searchRoutes from "../modules/search/search.routes.js";
import cartRoutes from "../modules/cart/cart.routes.js";
import couponRoutes from "../modules/coupon/coupon.routes.js";
import offerRoutes from "../modules/coupon/offer.routes.js";
import wishlistRoutes from "../modules/wishlist/wishlist.routes.js";
import checkoutRoutes from "../modules/order/checkout.routes.js";
import orderRoutes from "../modules/order/order.routes.js";
import paymentRoutes from "../modules/payment/payment.routes.js";
import notificationRoutes from "../modules/notification/notification.routes.js";
import bulkInquiryRoutes from "../modules/bulkInquiry/bulkInquiry.routes.js";
import bulkRequestRoutes from "../modules/bulkInquiry/bulkRequest.routes.js";
import faqRoutes from "../modules/support/faq.routes.js";
import supportRoutes from "../modules/support/support.routes.js";
import configRoutes from "../modules/appConfig/config.routes.js";
import homeRoutes from "../modules/appConfig/home.routes.js";
import uploadRoutes from "../modules/upload/upload.routes.js";
import webhookRoutes from "../modules/webhook/webhook.routes.js";
import adminRoutes from "../modules/admin/admin.routes.js";

const router = Router();

router.use("/auth", authRoutes);
router.use("/users", userRoutes);
router.use("/addresses", addressRoutes);
router.use("/categories", categoryRoutes);
router.use("/products", productRoutes);
router.use("/products", reviewRoutes); // /products/:id/reviews
router.use("/search", searchRoutes);
router.use("/cart", cartRoutes);
router.use("/coupons", couponRoutes);
router.use("/offers", offerRoutes);
router.use("/wishlist", wishlistRoutes);
router.use("/checkout", checkoutRoutes);
router.use("/orders", orderRoutes);
router.use("/payments", paymentRoutes);
router.use("/notifications", notificationRoutes);
router.use("/bulk-inquiries", bulkInquiryRoutes); // legacy app builds
router.use("/bulk-requests", bulkRequestRoutes);
router.use("/faqs", faqRoutes);
router.use("/support", supportRoutes);
router.use("/config", configRoutes);
router.use("/home", homeRoutes);
router.use("/uploads", uploadRoutes);
router.use("/webhooks", webhookRoutes);

// Admin panel API — all endpoints documented in API_SPEC.md.
// Lives under /admin/* with its own auth, RBAC, and response envelope
// (`{ success, data, meta }` for success; `{ success: false, error }` for failures).
router.use("/admin", adminRoutes);

export default router;
