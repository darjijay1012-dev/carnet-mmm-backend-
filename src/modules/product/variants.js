/**
 * Choices: the sizes, line types, colours… a product comes in.
 *
 * A product is either a single item, or the customer has something to choose:
 * a register in A4 or A5, single line or double line, red or blue. What there
 * is to choose from is `product.optionGroups`:
 *
 *   [{ key: "size",  label: "Size",   values: [{ value: "A4" }, { value: "A5" }] },
 *    { key: "color", label: "Colour", values: [{ value: "Red", hex, images }] }]
 *
 * and each combination that is really sold is a variant with
 * `attributes: { size: "A4", color: "Red" }` and its own stock and price.
 * A group with a single value is a plain fact ("A5"), not a choice; when every
 * group is, the product has no variants at all.
 *
 * For a product with choices:
 *  - `product.stock` is always the sum of its variants, so listings, filters,
 *    low-stock alerts and reports work without knowing about choices (kept in
 *    step by the model hook and by stock.js);
 *  - it can only be bought as one of its variants: never as "just the product".
 *
 * How the customer picks is up to the shop: `group.style` is "buttons",
 * "colors", "list" (a dropdown) or "photos". `product.textFields` is for what
 * they write themselves ("Name to print"); it has no stock or price of its own
 * and is kept on the cart line and the order.
 *
 * Variants of type "color" are the first version of this (colours only, with
 * the photos on the variant). They are read as a "color" group. Variants of any
 * other type keep their old meaning: own price and stock, separate from the
 * product's.
 *
 * Pure functions only; anything that writes lives in stock.js.
 */

export const OPTION = "option";
export const COLOR = "color";
export const CHOICE_TYPES = [OPTION, COLOR];

export const GROUP_STYLES = ["buttons", "colors", "list", "photos"];

export const isChoice = (variant) => CHOICE_TYPES.includes(variant?.type);

export const hasChoices = (product) => (product?.variants ?? []).some(isChoice);

export const choiceStock = (product) =>
  (product?.variants ?? []).reduce((sum, v) => sum + (isChoice(v) ? (v.stock ?? 0) : 0), 0);

/** What a variant stands for, e.g. `{ size: "A4", color: "Red" }`; null when it is not a choice. */
export const optionsOf = (variant) => {
  if (variant?.type === COLOR) return { color: variant.name };
  if (variant?.type === OPTION) return variant.attributes ?? {};
  return null;
};

/** The product's groups in one shape, whichever version saved them. */
export const optionGroupsOf = (product) => {
  if (product?.optionGroups?.length) {
    return product.optionGroups.map((g) => ({
      key: g.key,
      label: g.label,
      style: g.style ?? (g.key === "color" ? "colors" : "buttons"),
      note: g.note ?? "",
      values: g.values.map((v) => ({ value: v.value, hex: v.hex ?? null, images: [...(v.images ?? [])] })),
    }));
  }
  const colors = (product?.variants ?? []).filter((v) => v.type === COLOR);
  if (!colors.length) return [];
  return [
    {
      key: "color",
      label: "Colour",
      style: "colors",
      note: "",
      values: colors.map((v) => ({ value: v.name, hex: v.colorHex ?? null, images: [...(v.images ?? [])] })),
    },
  ];
};

/** "A4 · Single line · Red": how a combination is named in carts, orders and invoices. */
export const choiceName = (groups, options) =>
  groups
    .map((g) => options?.[g.key])
    .filter(Boolean)
    .join(" · ");

/** "A5 · Single line" for a product with nothing to choose; null when nothing is known. */
const factsName = (product) =>
  (product.optionGroups ?? [])
    .map((g) => g.values[0]?.value)
    .filter(Boolean)
    .join(" · ") || null;

/** The photos of one variant: its colour's, else its design's, else the product's. */
export const photosOf = (product, variant) => {
  if (variant?.images?.length) return variant.images;
  const options = optionsOf(variant) ?? {};
  const groups = product.optionGroups ?? [];
  for (const g of [...groups.filter((x) => x.key === "color"), ...groups.filter((x) => x.key !== "color")]) {
    const own = g.values.find((v) => v.value === options[g.key])?.images;
    if (own?.length) return own;
  }
  return product.images ?? [];
};

// ── What the customer writes ────────────────────────────────────────────────

export const textFieldsOf = (product) =>
  (product?.textFields ?? []).map((f) => ({
    key: f.key,
    label: f.label,
    note: f.note ?? "",
    required: f.required !== false,
    max: f.max ?? 30,
  }));

/** One line, no odd characters: it ends up on labels, bills and in messages. */
const cleanText = (text, max) =>
  String(text ?? "")
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, max)
    .trim();

/**
 * What was written for this product, as `[{ key, label, value }]`. `given` is
 * `{ key: text }` from the app, or the list a cart or order line keeps. Fields
 * the product does not have, and empty ones, are left out.
 */
export const textsOf = (product, given) => {
  const by = Array.isArray(given) ? Object.fromEntries(given.map((t) => [t.key, t.value])) : (given ?? {});
  return textFieldsOf(product)
    .map((f) => ({ key: f.key, label: f.label, value: cleanText(by[f.key], f.max) }))
    .filter((t) => t.value);
};

/** The first field that must be written and is not; null when all is there. */
export const missingText = (product, texts) =>
  textFieldsOf(product).find((f) => f.required && !texts.some((t) => t.key === f.key)) ?? null;

/** What shares one stock: the same product and the same choice of it. */
export const lineKey = (productId, variantId) => `${productId}|${variantId ?? ""}`;

/** What makes two lines the same thing in a cart: also what is written on it. */
export const itemKey = ({ productId, variantId, texts }) =>
  `${lineKey(productId, variantId)}|${(texts ?? [])
    .map((t) => `${t.key}=${t.value}`)
    .sort()
    .join("&")}`;

/** The photo for a cart or order line. */
export const linePhoto = (product, variant) =>
  (variant ? photosOf(product, variant)[0] : null) ?? product.thumbnail ?? product.images?.[0] ?? null;

/**
 * What a cart line (product + chosen variant) stands for right now.
 *
 * `needsChoice` is true when the product has choices and the line names none,
 * or one the store no longer sells. Such a line has no stock: selling it would
 * mean guessing which one to send.
 */
export const resolveLine = (product, variantId, given = null) => {
  const texts = textsOf(product, given);
  const written = texts.map((t) => `${t.label}: ${t.value}`);
  const variant = variantId ? ((product.variants ?? []).find((v) => v._id === variantId) ?? null) : null;
  const needsChoice = !variant && hasChoices(product);
  const name = variant?.name ?? (needsChoice ? null : factsName(product));
  return {
    variant,
    needsChoice,
    texts,
    // Everything whoever packs it must know, in one line.
    label: [name, ...written].filter(Boolean).join(" · ") || null,
    unitPrice: variant?.salePrice ?? product.salePrice,
    mrp: variant?.mrp ?? product.mrp,
    stock: needsChoice ? 0 : (variant?.stock ?? product.stock ?? 0),
    photo: linePhoto(product, variant),
  };
};
