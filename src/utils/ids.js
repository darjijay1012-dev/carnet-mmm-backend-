import { ulid } from "ulid";

const prefixedId = (prefix) => () => `${prefix}_${ulid()}`;

export const newUserId = prefixedId("u");
export const newAddressId = prefixedId("addr");
export const newProductId = prefixedId("p");
export const newVariantId = prefixedId("v");
export const newCategoryId = prefixedId("cat");
export const newSubCategoryId = prefixedId("sub");
export const newCartId = prefixedId("cart");
export const newCartItemId = prefixedId("ci");
export const newCouponId = prefixedId("cp");
export const newOrderId = prefixedId("ord");
export const newOrderItemId = prefixedId("oi");
export const newPaymentId = prefixedId("pmt");
export const newRefundId = prefixedId("ref");
export const newReturnId = prefixedId("rt");
export const newReviewId = prefixedId("rv");
export const newNotificationId = prefixedId("n");
export const newBulkInquiryId = prefixedId("bi");
export const newBulkItemId = prefixedId("bit");
export const newBulkQuoteLineId = prefixedId("bql");
export const newTicketId = prefixedId("tk");
export const newMessageId = prefixedId("msg");
export const newFaqId = prefixedId("faq");
export const newBannerId = prefixedId("bn");
export const newSessionId = prefixedId("ve");
export const newRequestId = prefixedId("req");

/** Public-facing human-friendly order number, e.g. "CN-028491". */
export const newOrderNumber = () => {
  const n = Math.floor(100_000 + Math.random() * 900_000);
  return `CN-${n}`;
};
