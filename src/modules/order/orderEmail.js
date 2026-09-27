import logger from "../../config/logger.js";
import { sendMail } from "../../services/mail.service.js";
import { orderConfirmation } from "../../services/emailTemplates.js";
import { getStoreSettings } from "../admin/settings/storeSettings.js";
import User from "../user/user.model.js";
import Order from "./order.model.js";

/**
 * Email the customer an order confirmation, when Settings → Notifications →
 * "Order confirmation email" is on.
 *
 * Exactly once per order: `confirmationEmailSentAt` is claimed atomically, so
 * the app's payment-verify call and the Razorpay webhook racing each other
 * cannot both send it. Best-effort — never throws into the order flow.
 */
export const sendOrderConfirmationEmail = async (order) => {
  try {
    const { notifications } = await getStoreSettings();
    if (!notifications.orderConfirmationEmail) return { sent: false, reason: "disabled" };

    const claimed = await Order.findOneAndUpdate(
      { _id: order._id, confirmationEmailSentAt: null },
      { $set: { confirmationEmailSentAt: new Date() } },
      { new: true },
    ).lean();
    if (!claimed) return { sent: false, reason: "already_sent" };

    const user = await User.findById(claimed.userId).select("email name").lean();
    if (!user?.email) return { sent: false, reason: "no_email" };

    const mail = orderConfirmation({
      name: (claimed.address?.name || user.name || "").split(" ")[0],
      orderNumber: claimed.orderNumber,
      items: claimed.items,
      subtotal: claimed.subtotal,
      delivery: claimed.delivery,
      discount: claimed.discount,
      couponCode: claimed.couponCode,
      total: claimed.total,
      paymentMethod: claimed.payment?.method,
      address: claimed.address,
    });
    const res = await sendMail({ to: user.email, ...mail });
    if (!res.sent) {
      // Release the claim so a later trigger (e.g. the webhook) can retry.
      await Order.updateOne({ _id: claimed._id }, { $set: { confirmationEmailSentAt: null } });
    }
    return res;
  } catch (err) {
    logger.error({ err, orderId: order?._id }, "order confirmation email failed");
    return { sent: false, reason: "error" };
  }
};

export default { sendOrderConfirmationEmail };
