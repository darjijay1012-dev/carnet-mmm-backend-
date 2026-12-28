import mongoose from "mongoose";
import Product from "../../product/product.model.js";
import Category from "../../category/category.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination, parseSort } from "../admin.response.js";
import { PRODUCT_STATUS } from "../admin.mappers.js";
import { writeAudit } from "../models/auditLog.model.js";
import { COLOR, OPTION, choiceName, hasChoices, optionGroupsOf, optionsOf, textFieldsOf } from "../../product/variants.js";

const lowStockThresholdOf = (p) => p.lowStockThreshold ?? 5;

const toAdminProduct = (p, categoryName, subcategoryName) => ({
  id: p._id,
  name: p.name,
  brand: p.brand,
  sku: p.sku ?? null,
  category: categoryName ?? p.categoryId,
  subcategory: subcategoryName ?? p.subcategoryId,
  description: p.description ?? "",
  mrp: p.mrp,
  salePrice: p.salePrice,
  stock: p.stock ?? 0,
  lowStockThreshold: lowStockThresholdOf(p),
  weightKg: p.weightKg ?? null,
  gstRate: p.gstRate ?? null,
  hsnCode: p.hsnCode ?? null,
  status: PRODUCT_STATUS.toDisplay(p),
  featured: Boolean(p.featured),
  bestSeller: Boolean(p.bestSeller || (p.badges ?? []).includes("Best Seller")),
  newArrival: Boolean(p.newArrival || p.isNew),
  imageUrl: p.thumbnail ?? p.images?.[0] ?? null,
  images: p.images ?? [],
  tags: p.tags ?? [],
  slug: p.slug,
  kind: p.kind ?? null,
  optionGroups: optionGroupsOf(p),
  textFields: textFieldsOf(p),
  hasChoices: hasChoices(p),
  // Colours and nothing else, saved the first way: all an admin panel not yet
  // updated can edit.
  hasColors: (p.variants ?? []).some((v) => v.type === COLOR),
  variants: (p.variants ?? []).map((v) => ({
    id: v._id,
    type: v.type ?? "variant",
    value: v.name,
    options: optionsOf(v),
    priceOffset: (v.salePrice ?? p.salePrice) - p.salePrice,
    salePrice: v.salePrice ?? p.salePrice,
    mrp: v.mrp ?? p.mrp,
    stock: v.stock ?? 0,
    sku: v.sku ?? null,
    colorHex: v.colorHex ?? null,
    images: v.images ?? [],
  })),
  lastRestocked: p.lastRestockedAt ?? p.updatedAt,
});

const hydrate = async (docs) => {
  const catIds = [...new Set(docs.map((d) => d.categoryId).filter(Boolean))];
  const cats = catIds.length ? await Category.find({ _id: mongoose.trusted({ $in: catIds }) }).lean() : [];
  const byId = new Map(cats.map((c) => [c._id, c]));
  return docs.map((d) => {
    const c = byId.get(d.categoryId);
    const sub = c?.subcategories?.find((s) => s._id === d.subcategoryId);
    return toAdminProduct(d, c?.name, sub?.name);
  });
};

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const sort = parseSort(
    q.sort,
    { name: "name", price: "salePrice", stock: "stock", created: "createdAt", sales: "salesCount" },
    { createdAt: -1 },
  );

  // Test Mode products are managed from the Test Mode panel only: listing them
  // here would let someone set a ₹10 test item Active for every customer.
  const filter = { isTest: { $ne: true } };
  if (q.category && q.category !== "All") {
    // Accept category name or id
    const c = await Category.findOne({ $or: [{ _id: q.category }, { name: q.category }, { slug: q.category }] }).lean();
    filter.categoryId = c?._id ?? q.category;
  }
  if (q.status && q.status !== "All") {
    if (q.status === "Draft") filter.isActive = false;
    else if (q.status === "Out of Stock") {
      filter.isActive = true;
      filter.stock = mongoose.trusted({ $lte: 0 });
    } else {
      filter.isActive = true;
      filter.stock = mongoose.trusted({ $gt: 0 });
    }
  }
  if (q.featured !== undefined) filter.featured = q.featured;
  if (q.lowStock) {
    filter.$expr = { $lte: ["$stock", { $ifNull: ["$lowStockThreshold", 5] }] };
  }
  if (q.search) {
    const r = new RegExp(q.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ name: r }, { brand: r }, { sku: r }, { slug: r }, { "variants.sku": r }];
  }

  const [docs, total] = await Promise.all([
    Product.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Product.countDocuments(filter),
  ]);
  const data = await hydrate(docs);
  return { data, meta: buildMeta(page, limit, total) };
};

export const getById = async (id) => {
  const p = await Product.findOne({ $or: [{ _id: id }, { slug: id }] }).lean();
  if (!p) throw ApiError.notFound("NOT_FOUND", "Product not found");
  const [admin] = await hydrate([p]);
  return admin;
};

const badChoices = (message, field = "variants") => ApiError.badRequest("VALIDATION_ERROR", message, { field });

/**
 * Every "option" variant must name exactly one value of every group, and no
 * two may be the same combination. Anything else would be something in the shop
 * that the customer cannot pick, or two prices for one thing.
 */
const assertChoicesAddUp = (groups, variants) => {
  const options = variants.filter((v) => v.type === OPTION);
  const toChoose = groups.filter((g) => g.values.length > 1);
  if (!options.length) {
    if (toChoose.length && !variants.length) {
      throw badChoices(`Enter the stock for each ${toChoose[0].label.toLowerCase()}`);
    }
    return;
  }
  const seen = new Set();
  for (const v of options) {
    const name = choiceName(groups, v.options) || "This one";
    if (Object.keys(v.options).length !== groups.length) throw badChoices(`${name} doesn't match the choices`);
    for (const g of groups) {
      if (!g.values.some((x) => x.value === v.options[g.key])) throw badChoices(`${name}: choose its ${g.label.toLowerCase()}`);
    }
    if (seen.has(name)) throw badChoices(`${name} is there twice`);
    seen.add(name);
  }
  for (const g of groups) {
    const unused = g.values.find((x) => !options.some((v) => v.options[g.key] === x.value));
    if (unused) throw badChoices(`Enter the stock for ${unused.value}, or take it off`);
  }
};

/**
 * Variants as stored. One that already exists keeps its `_id` (matched by id,
 * else by name), because carts and past orders refer to it: replacing the ids
 * on every save would empty the chosen size or colour out of every cart.
 */
const buildVariants = (input, basePrice, groups = [], existing = []) => {
  const nameOf = (v) => (v.type === OPTION ? choiceName(groups, v.options) : v.value);
  const byId = new Map(existing.map((v) => [v._id, v]));
  const taken = new Set(input.map((v) => v.id).filter((id) => byId.has(id)));
  return input.map((v) => {
    const name = nameOf(v);
    let before = byId.get(v.id);
    if (!before) {
      before = existing.find((e) => !taken.has(e._id) && e.name.toLowerCase() === name.toLowerCase());
      if (before) taken.add(before._id);
    }
    return {
      ...(before ? { _id: before._id } : {}),
      type: v.type,
      name,
      // Not something the form shows, so not something saving it may clear.
      sku: v.sku === undefined ? (before?.sku ?? null) : v.sku || null,
      salePrice: Math.max(0, v.salePrice ?? basePrice + (v.priceOffset ?? 0)),
      mrp: v.mrp === undefined ? (before?.mrp ?? null) : v.mrp,
      stock: v.stock ?? 0,
      ...(v.type === OPTION
        ? { colorHex: null, images: [], attributes: v.options }
        : { colorHex: v.colorHex ?? null, images: v.images ?? [], attributes: before?.attributes ?? {} }),
    };
  });
};

/**
 * What follows from the choices, worked out here so it can never disagree with
 * them. Returns only the fields it decides:
 *  - photos: a product in several colours is listed with its first colour's,
 *    and one with no photo of its own with that of its first design;
 *  - price: one with several prices is listed (sorted, filtered) at its lowest.
 */
const fromChoices = (groups, variants, ownPhotos = []) => {
  const firstPhotos = (list) => list.flatMap((g) => g.values).find((v) => v.images?.length)?.images;
  const design = ownPhotos?.length ? null : firstPhotos(groups);
  if (!hasChoices({ variants })) return design ? { images: design, thumbnail: design[0] } : {};
  const photos =
    firstPhotos(groups.filter((g) => g.key === "color")) ?? variants.find((v) => v.images.length)?.images ?? design;
  const options = variants.filter((v) => v.type === OPTION);
  const cheapest = options.length ? options.reduce((a, b) => (b.salePrice < a.salePrice ? b : a)) : null;
  return {
    ...(photos?.length ? { images: photos, thumbnail: photos[0] } : {}),
    ...(cheapest ? { salePrice: cheapest.salePrice, ...(cheapest.mrp ? { mrp: cheapest.mrp } : {}) } : {}),
  };
};

const buildProductFromBody = async (body) => {
  const cat = await Category.findOne({
    $or: [{ _id: body.category }, { name: body.category }, { slug: body.category }],
  }).lean();
  if (!cat) throw ApiError.badRequest("VALIDATION_ERROR", "Unknown category", { field: "category" });
  let subId = null;
  if (body.subcategory) {
    const sub = (cat.subcategories ?? []).find(
      (s) => s._id === body.subcategory || s.name === body.subcategory || s.slug === body.subcategory,
    );
    subId = sub?._id ?? null;
  }
  const optionGroups = body.optionGroups ?? [];
  assertChoicesAddUp(optionGroups, body.variants ?? []);
  const variants = buildVariants(body.variants ?? [], body.salePrice, optionGroups);
  const images = body.images ?? (body.imageUrl ? [body.imageUrl] : []);
  return {
    name: body.name,
    brand: body.brand,
    sku: body.sku,
    slug: body.slug,
    categoryId: cat._id,
    subcategoryId: subId,
    description: body.description ?? "",
    mrp: body.mrp,
    salePrice: body.salePrice,
    stock: body.stock ?? 0,
    lowStockThreshold: body.lowStockThreshold ?? 5,
    weightKg: body.weightKg ?? null,
    gstRate: body.gstRate ?? null,
    hsnCode: body.hsnCode || null,
    isActive: body.status ? body.status === "Active" : true,
    featured: body.featured ?? false,
    bestSeller: body.bestSeller ?? false,
    newArrival: body.newArrival ?? false,
    isNew: body.newArrival ?? false,
    thumbnail: body.imageUrl ?? images[0] ?? null,
    images,
    tags: body.tags ?? [],
    kind: body.kind ?? null,
    optionGroups,
    textFields: body.textFields ?? [],
    variants,
    ...fromChoices(optionGroups, variants, images),
  };
};

export const create = async (body, req) => {
  const data = await buildProductFromBody(body);
  try {
    const doc = await Product.create(data);
    await writeAudit({ req, action: "product.create", resource: "product", resourceId: doc._id, after: data });
    return getById(doc._id);
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict("CONFLICT", "SKU or slug already exists");
    throw e;
  }
};

export const update = async (id, body, req) => {
  const existing = await Product.findById(id);
  if (!existing) throw ApiError.notFound("NOT_FOUND", "Product not found");
  if (existing.isTest && body.status === "Active") {
    throw ApiError.badRequest("TEST_PRODUCT", "Test Mode products can't be made visible to customers.");
  }
  const patch = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.brand !== undefined) patch.brand = body.brand;
  if (body.sku !== undefined) patch.sku = body.sku;
  if (body.slug !== undefined) patch.slug = body.slug;
  if (body.description !== undefined) patch.description = body.description;
  if (body.mrp !== undefined) patch.mrp = body.mrp;
  if (body.salePrice !== undefined) patch.salePrice = body.salePrice;
  if (body.stock !== undefined) patch.stock = body.stock;
  if (body.lowStockThreshold !== undefined) patch.lowStockThreshold = body.lowStockThreshold;
  if (body.weightKg !== undefined) patch.weightKg = body.weightKg;
  if (body.gstRate !== undefined) patch.gstRate = body.gstRate;
  if (body.hsnCode !== undefined) patch.hsnCode = body.hsnCode || null;
  if (body.status !== undefined) patch.isActive = body.status === "Active";
  if (body.featured !== undefined) patch.featured = body.featured;
  if (body.bestSeller !== undefined) patch.bestSeller = body.bestSeller;
  if (body.newArrival !== undefined) {
    patch.newArrival = body.newArrival;
    patch.isNew = body.newArrival;
  }
  if (body.tags !== undefined) patch.tags = body.tags;
  if (body.imageUrl !== undefined) patch.thumbnail = body.imageUrl;
  if (body.images !== undefined) patch.images = body.images;
  if (body.category !== undefined) {
    const cat = await Category.findOne({
      $or: [{ _id: body.category }, { name: body.category }, { slug: body.category }],
    }).lean();
    if (cat) patch.categoryId = cat._id;
  }
  if (body.subcategory !== undefined) {
    const cat = await Category.findById(patch.categoryId ?? existing.categoryId).lean();
    const sub = (cat?.subcategories ?? []).find(
      (s) => s._id === body.subcategory || s.name === body.subcategory || s.slug === body.subcategory,
    );
    patch.subcategoryId = sub?._id ?? null;
  }
  if (body.kind !== undefined) patch.kind = body.kind;
  if (body.textFields !== undefined) patch.textFields = body.textFields;
  if (body.variants !== undefined || body.optionGroups !== undefined) {
    const before = existing.toObject();
    // Colours saved the older way describe themselves; they have no groups.
    const groups =
      body.optionGroups ?? (body.variants?.some((v) => v.type === COLOR) ? [] : (before.optionGroups ?? []));
    patch.optionGroups = groups;
    if (body.variants !== undefined) {
      assertChoicesAddUp(groups, body.variants);
      patch.variants = buildVariants(body.variants, patch.salePrice ?? existing.salePrice, groups, before.variants ?? []);
      if (hasChoices(patch) && body.images !== undefined) patch.thumbnail = body.images[0] ?? null;
      Object.assign(patch, fromChoices(groups, patch.variants, body.images ?? before.images));
    } else if (hasChoices(before)) {
      throw badChoices("Send the sizes and colours together with their stock");
    }
  } else if (patch.salePrice !== undefined && existing.variants.length) {
    // Only the product's price changed: each variant keeps its difference.
    const shift = patch.salePrice - existing.salePrice;
    patch.variants = existing
      .toObject()
      .variants.map((v) => ({ ...v, salePrice: Math.max(0, (v.salePrice ?? existing.salePrice) + shift) }));
  }

  Object.assign(existing, patch);
  await existing.save();
  await writeAudit({ req, action: "product.update", resource: "product", resourceId: id, after: patch });
  return getById(id);
};

/**
 * The kinds of choice the shop made up itself, latest first, so one that was
 * set up for one product is a tap away for the next. Each comes with every
 * value it was ever used with, and the kinds of item (book, pen…) it was for.
 */
export const ownChoices = async () => {
  const docs = await Product.find({
    $or: [{ "optionGroups.key": /^own/ }, { "textFields.0": mongoose.trusted({ $exists: true }) }],
  })
    .sort({ updatedAt: -1 })
    .limit(300)
    .select("optionGroups textFields kind")
    .lean();
  const found = new Map();
  const add = (id, make, kind) => {
    const known = found.get(id) ?? { ...make(), kinds: [] };
    if (kind && !known.kinds.includes(kind)) known.kinds.push(kind);
    found.set(id, known);
    return known;
  };
  for (const d of docs) {
    for (const g of (d.optionGroups ?? []).filter((x) => x.key.startsWith("own"))) {
      const make = () => ({ label: g.label, style: g.style ?? "buttons", note: g.note ?? "", values: [] });
      const known = add(`pick|${g.label.toLowerCase()}`, make, d.kind);
      for (const v of g.values) {
        if (known.values.length < 60 && !known.values.some((x) => x.value.toLowerCase() === v.value.toLowerCase())) {
          known.values.push({ value: v.value, hex: v.hex ?? null, images: v.images ?? [] });
        }
      }
    }
    for (const f of textFieldsOf(d)) {
      add(`text|${f.label.toLowerCase()}`, () => ({ label: f.label, style: "text", note: f.note, required: f.required, max: f.max, values: [] }), d.kind);
    }
  }
  return [...found.values()].slice(0, 30);
};

export const remove = async (id, req) => {
  const doc = await Product.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Product not found");
  await doc.deleteOne();
  await writeAudit({ req, action: "product.delete", resource: "product", resourceId: id });
  return { deleted: true };
};

export const bulkPatch = async ({ ids, patch }, req) => {
  const dbPatch = {};
  if (patch.featured !== undefined) dbPatch.featured = patch.featured;
  if (patch.bestSeller !== undefined) dbPatch.bestSeller = patch.bestSeller;
  if (patch.newArrival !== undefined) {
    dbPatch.newArrival = patch.newArrival;
    dbPatch.isNew = patch.newArrival;
  }
  if (patch.status !== undefined) dbPatch.isActive = patch.status === "Active";
  const result = await Product.updateMany(
    { _id: mongoose.trusted({ $in: ids }), isTest: mongoose.trusted({ $ne: true }) },
    { $set: dbPatch },
  );
  await writeAudit({ req, action: "product.bulk", resource: "product", meta: { ids, patch } });
  return { matched: result.matchedCount, modified: result.modifiedCount };
};

export const duplicate = async (id, req) => {
  const original = await Product.findById(id).lean();
  if (!original) throw ApiError.notFound("NOT_FOUND", "Product not found");
  const suffix = Date.now().toString(36).slice(-4);
  const clone = {
    ...original,
    _id: undefined,
    createdAt: undefined,
    updatedAt: undefined,
    name: `${original.name} (Copy)`,
    slug: `${original.slug}-copy-${suffix}`,
    sku: original.sku ? `${original.sku}-COPY-${suffix.toUpperCase()}` : undefined,
    isActive: false,
    salesCount: 0,
    variants: (original.variants ?? []).map(({ _id, ...v }) => v),
  };
  try {
    const doc = await Product.create(clone);
    await writeAudit({ req, action: "product.duplicate", resource: "product", resourceId: doc._id, meta: { sourceId: id } });
    return getById(doc._id);
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict("CONFLICT", "Generated SKU or slug collision; retry");
    throw e;
  }
};

export const lowStock = async () => {
  const docs = await Product.find({
    $expr: { $lte: ["$stock", { $ifNull: ["$lowStockThreshold", 5] }] },
    isActive: true,
  })
    .limit(200)
    .lean();
  return hydrate(docs);
};

export const importProducts = async (csvText, req) => {
  // Minimal CSV import: name,brand,sku,slug,category,mrp,salePrice,stock,lowStockThreshold
  const lines = csvText.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { imported: 0, failed: 0, errors: [] };
  const headers = lines[0].split(",").map((s) => s.trim());
  const idx = (h) => headers.indexOf(h);
  let imported = 0;
  const errors = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(",");
    try {
      const body = {
        name: cols[idx("name")],
        brand: cols[idx("brand")],
        sku: cols[idx("sku")],
        slug: cols[idx("slug")] || cols[idx("name")]?.toLowerCase().replace(/\s+/g, "-"),
        category: cols[idx("category")],
        mrp: Number(cols[idx("mrp")]),
        salePrice: Number(cols[idx("salePrice")]),
        stock: Number(cols[idx("stock")] ?? 0),
        lowStockThreshold: Number(cols[idx("lowStockThreshold")] ?? 5),
      };
      // eslint-disable-next-line no-await-in-loop
      await create(body, req);
      imported += 1;
    } catch (e) {
      errors.push({ row: i + 1, field: e.field, message: e.message });
    }
  }
  return { imported, failed: errors.length, errors };
};

export { toAdminProduct };
