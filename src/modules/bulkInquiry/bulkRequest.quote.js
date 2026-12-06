import mongoose from "mongoose";
import ApiError from "../../utils/ApiError.js";
import Product from "../product/product.model.js";
import { DEFAULT_SETTINGS } from "../admin/models/settings.model.js";
import { computeTax, toPaise } from "../order/invoice.service.js";

/**
 * Bulk quote pricing. Every figure is recomputed here from the lines the admin
 * typed — client totals are never trusted.
 *
 * Prices are GST-INCLUSIVE, like the rest of the store. The GST contained in
 * each line is extracted with the tax invoice's own computeTax (discount
 * apportioned by value, per-line rounding in integer paise, CGST+SGST in the
 * home state else IGST, delivery untaxed), so the quote, the tax invoice and
 * its PDF always agree to the paisa.
 *
 * total = Σ lineTotal − discount + delivery.
 */

const rupees = (paise) => Math.round(paise) / 100;

/** The order-shaped object computeTax / the invoice renderer understand. */
export const quoteAsOrderLike = (quote, state) => ({
  items: (quote?.lines ?? []).map((l) => ({
    productId: l.productId ?? null,
    name: l.name,
    hsnCode: l.hsnCode ?? null,
    gstRate: l.gstRate,
    qty: l.qty,
    unitPrice: l.unitPrice,
    lineTotal: l.lineTotal,
  })),
  discount: quote?.discount ?? 0,
  delivery: quote?.delivery ?? 0,
  total: quote?.total ?? 0,
  address: { state: state ?? null },
});

/** GST contained in a priced quote, for the billing state. */
export const taxForQuote = (quote, state, settings) => {
  const f = computeTax(quoteAsOrderLike(quote, state), {}, settings);
  return {
    taxableValue: rupees(f.taxableTotal),
    tax: {
      cgst: rupees(f.cgstTotal),
      sgst: rupees(f.sgstTotal),
      igst: rupees(f.igstTotal),
      total: rupees(f.taxTotal),
    },
  };
};

const loadProducts = async (ids) => {
  const unique = [...new Set(ids.filter(Boolean))];
  if (!unique.length) return {};
  const products = await Product.find({ _id: mongoose.trusted({ $in: unique }) })
    .select("name hsnCode gstRate")
    .lean();
  return Object.fromEntries(products.map((p) => [p._id, p]));
};

/**
 * Price a quote.
 *
 * @param {object} input   `{ lines, discount, delivery, notes, validUntil }` (validated).
 * @param {object} ctx     `{ state, settings }` — billing state and merged store settings.
 * @returns the quote sub-document (rupees, 2 dp).
 */
export const computeQuote = async (input, { state = null, settings = DEFAULT_SETTINGS } = {}) => {
  const products = await loadProducts((input.lines ?? []).map((l) => l.productId));
  const defaultRate = settings?.tax?.defaultGstRate ?? DEFAULT_SETTINGS.tax.defaultGstRate;

  const lines = (input.lines ?? []).map((l, i) => {
    const product = l.productId ? products[l.productId] : null;
    if (l.productId && !product) {
      throw ApiError.badRequest("PRODUCT_NOT_FOUND", "This product no longer exists.", {
        field: `lines.${i}.productId`,
      });
    }
    const name = (l.name ?? "").trim() || product?.name;
    if (!name) {
      throw ApiError.badRequest("VALIDATION_ERROR", "Enter a name for this line.", { field: `lines.${i}.name` });
    }
    const unitPaise = toPaise(l.unitPrice);
    return {
      ...(l._id ? { _id: l._id } : {}),
      productId: product ? l.productId : null,
      name,
      hsnCode: (l.hsnCode ?? "").trim() || product?.hsnCode || null,
      gstRate: Number(l.gstRate ?? product?.gstRate ?? defaultRate),
      qty: l.qty,
      unitPrice: rupees(unitPaise),
      lineTotal: rupees(unitPaise * l.qty),
    };
  });

  const subtotalPaise = lines.reduce((a, l) => a + toPaise(l.lineTotal), 0);
  const discountPaise = toPaise(input.discount ?? 0);
  const deliveryPaise = toPaise(input.delivery ?? 0);
  if (discountPaise > subtotalPaise) {
    throw ApiError.badRequest("DISCOUNT_EXCEEDS_SUBTOTAL", "The discount can't be more than the subtotal.", {
      field: "discount",
    });
  }

  const quote = {
    lines,
    subtotal: rupees(subtotalPaise),
    discount: rupees(discountPaise),
    delivery: rupees(deliveryPaise),
    total: rupees(subtotalPaise - discountPaise + deliveryPaise),
    notes: input.notes?.trim() ? input.notes.trim() : null,
    validUntil: input.validUntil ?? null,
    updatedAt: new Date(),
  };
  return { ...quote, ...taxForQuote(quote, state, settings) };
};
