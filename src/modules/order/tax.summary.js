import Product from "../product/product.model.js";
import { getStoreSettings } from "../admin/settings/storeSettings.js";
import { computeTax } from "./invoice.service.js";

/**
 * The customer-facing GST line for a cart, a quote or an order.
 *
 * Deliberately a thin wrapper over the invoice's own computeTax rather than a
 * second implementation. The requirement is that the figure shown at checkout
 * is the figure on the tax invoice, to the paisa — and the invoice extracts
 * tax per line, in integer paise, after apportioning the discount, with
 * per-line rounding. Re-deriving that anywhere else would drift by a rupee on
 * exactly the orders a customer would notice.
 *
 * Prices are GST-inclusive (Legal Metrology MRP, and the order schema has no
 * tax term), so this reports tax *contained in* the total, not added to it.
 * Delivery is not taxed, matching the invoice.
 */

/**
 * @param {object} orderLike `{ items: [{productId, qty, unitPrice, lineTotal}],
 *   discount, delivery, total }` — a cart quote or an order document.
 * @returns {Promise<{amount: number, rate: number|null, inclusive: true}>}
 *   `amount` in rupees, `rate` only when every line shares one rate.
 */
export const gstSummary = async (orderLike) => {
  const items = orderLike?.items ?? [];
  if (!items.length) return { amount: 0, rate: null, inclusive: true };

  const [settings, products] = await Promise.all([
    getStoreSettings(),
    Product.find({ _id: { $in: items.map((i) => i.productId).filter(Boolean) } })
      .select("gstRate hsn sku")
      .lean(),
  ]);

  const productMap = Object.fromEntries(products.map((p) => [p._id, p]));
  const tax = computeTax(orderLike, productMap, settings);

  return {
    // computeTax works in paise; the app renders rupees.
    amount: tax.taxTotal / 100,
    rate: tax.uniformRate,
    inclusive: true,
  };
};

/** Never let a display-only tax line break pricing or checkout. */
export const gstSummarySafe = async (orderLike) => {
  try {
    return await gstSummary(orderLike);
  } catch {
    return { amount: 0, rate: null, inclusive: true, unavailable: true };
  }
};
