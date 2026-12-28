/**
 * Product colours.
 *
 * A product is either a single item, or it comes in colours. Each colour is a
 * variant with `type: "color"` and has its own swatch, photos, stock, SKU and
 * (optionally) price. For such a product:
 *
 *  - `product.stock` is always the sum of its colours, so listings, filters,
 *    low-stock alerts and reports keep working without knowing about colours
 *    (kept in step by the model hook and by stock.js);
 *  - `product.images` are the first colour's photos, which is what a card
 *    shows before a colour is chosen;
 *  - it can only be bought in a colour: never as "just the product".
 *
 * Variants of any other type keep their old meaning (own price and stock,
 * separate from the product's).
 *
 * Pure functions only; anything that writes lives in stock.js.
 */

export const COLOR = "color";

export const isColor = (variant) => variant?.type === COLOR;

export const hasColors = (product) => (product?.variants ?? []).some(isColor);

export const colorStock = (product) =>
  (product?.variants ?? []).reduce((sum, v) => sum + (isColor(v) ? (v.stock ?? 0) : 0), 0);

/** The photo for a cart or order line: the colour's own, else the product's. */
export const linePhoto = (product, variant) =>
  variant?.images?.[0] ?? product.thumbnail ?? product.images?.[0] ?? null;

/**
 * What a cart line (product + chosen variant) stands for right now.
 *
 * `needsColor` is true when the product comes in colours and the line names
 * none, or one the store has since removed. Such a line has no stock: selling
 * it would mean guessing which colour to send.
 */
export const resolveLine = (product, variantId) => {
  const variant = variantId ? ((product.variants ?? []).find((v) => v._id === variantId) ?? null) : null;
  const needsColor = !variant && hasColors(product);
  return {
    variant,
    needsColor,
    unitPrice: variant?.salePrice ?? product.salePrice,
    mrp: variant?.mrp ?? product.mrp,
    stock: needsColor ? 0 : (variant?.stock ?? product.stock ?? 0),
    photo: linePhoto(product, variant),
  };
};
