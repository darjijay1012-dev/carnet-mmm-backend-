import mongoose from "mongoose";
import Product from "../../product/product.model.js";
import Category from "../../category/category.model.js";
import ApiError from "../../../utils/ApiError.js";
import { parseCsv } from "../../../utils/csv.js";
import { slugify, uniqueSlug } from "../../../utils/slug.js";
import { buildMeta, parsePagination, parseSort } from "../admin.response.js";
import { PRODUCT_STATUS } from "../admin.mappers.js";
import { writeAudit } from "../models/auditLog.model.js";
import { createProductSchema } from "./products.validation.js";

const lowStockThresholdOf = (p) => p.lowStockThreshold ?? 5;

const toAdminProduct = (p, categoryName, subcategoryName) => ({
  id: p._id,
  name: p.name,
  brand: p.brand,
  sku: p.sku ?? null,
  category: categoryName ?? p.categoryId,
  subcategory: subcategoryName ?? p.subcategoryId,
  // Ids alongside the display names, so the edit form can select by id.
  categoryId: p.categoryId ?? null,
  subcategoryId: p.subcategoryId ?? null,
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
  variants: (p.variants ?? []).map((v) => ({
    type: v.type ?? "variant",
    value: v.value ?? v.name,
    priceOffset: typeof v.priceOffset === "number" ? v.priceOffset : (v.salePrice ?? p.salePrice) - p.salePrice,
    stock: v.stock ?? 0,
    sku: v.sku ?? null,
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
    filter.$or = [{ name: r }, { brand: r }, { sku: r }, { slug: r }];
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

// ── category / slug resolution ──────────────────────────────────────────────

const matchesRef = (ref) => (x) => x._id === ref || x.slug === ref || x.name?.toLowerCase() === ref.toLowerCase();

/**
 * The category a product body names, by id, name or slug. A subcategory name
 * also resolves (to its parent): the CSV template's "category" column is often
 * filled with "Notebooks" rather than the parent "School Stationery".
 */
const resolveCategory = async (ref) => {
  const wanted = String(ref).trim();
  const cats = await Category.find().lean();
  const parent = cats.find(matchesRef(wanted));
  if (parent) return { cat: parent, impliedSub: null };
  for (const cat of cats) {
    const sub = (cat.subcategories ?? []).find(matchesRef(wanted));
    if (sub) return { cat, impliedSub: sub };
  }
  throw ApiError.badRequest(
    "VALIDATION_ERROR",
    `Category "${wanted}" doesn't exist. Pick one from the list, or create it under Categories first.`,
    { field: "category" },
  );
};

const resolveSubcategory = (cat, ref) => {
  const sub = (cat.subcategories ?? []).find(matchesRef(String(ref).trim()));
  if (!sub) {
    throw ApiError.badRequest("VALIDATION_ERROR", `"${ref}" is not a subcategory of "${cat.name}"`, {
      field: "subcategory",
    });
  }
  return sub;
};

const slugTaken = (excludeId) => async (candidate) =>
  Boolean(await Product.exists({ slug: candidate, ...(excludeId ? { _id: { $ne: excludeId } } : {}) }));

/** The operator's slug (must be free), or one derived from the product name. */
const productSlugFor = async ({ name, slug }, excludeId = null) => {
  if (slug === undefined || slug === null) return uniqueSlug(name, slugTaken(excludeId), { fallback: "product" });
  const wanted = slugify(slug);
  if (!wanted) throw ApiError.badRequest("VALIDATION_ERROR", "Slug must contain letters or numbers", { field: "slug" });
  if (await slugTaken(excludeId)(wanted)) {
    throw ApiError.conflict("CONFLICT", `The URL slug "${wanted}" is already used by another product`, { field: "slug" });
  }
  return wanted;
};

const assertPriceWithinMrp = (mrp, salePrice) => {
  if (typeof mrp === "number" && typeof salePrice === "number" && salePrice > mrp) {
    throw ApiError.badRequest("VALIDATION_ERROR", "Sale price can't be more than the MRP", { field: "salePrice" });
  }
};

const duplicateKey = (e) => {
  if (e?.code !== 11000) return e;
  const field = Object.keys(e.keyValue ?? e.keyPattern ?? {})[0] ?? "slug";
  return ApiError.conflict("CONFLICT", `Another product already uses this ${field === "sku" ? "SKU" : "URL slug"}`, {
    field,
  });
};

const buildProductFromBody = async (body) => {
  const { cat, impliedSub } = await resolveCategory(body.category);
  const sub = body.subcategory ? resolveSubcategory(cat, body.subcategory) : impliedSub;
  assertPriceWithinMrp(body.mrp, body.salePrice);
  const images = body.images ?? (body.imageUrl ? [body.imageUrl] : []);
  return {
    name: body.name,
    brand: body.brand,
    sku: body.sku ?? null,
    slug: await productSlugFor(body),
    categoryId: cat._id,
    subcategoryId: sub?._id ?? null,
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
    variants: (body.variants ?? []).map((v) => ({
      name: v.value,
      sku: v.sku ?? null,
      salePrice: body.salePrice + (v.priceOffset ?? 0),
      stock: v.stock ?? 0,
      type: v.type,
      value: v.value,
      priceOffset: v.priceOffset ?? 0,
    })),
  };
};

export const create = async (body, req) => {
  const data = await buildProductFromBody(body);
  try {
    const doc = await Product.create(data);
    await writeAudit({ req, action: "product.create", resource: "product", resourceId: doc._id, after: data });
    return getById(doc._id);
  } catch (e) {
    throw duplicateKey(e);
  }
};

export const update = async (id, body, req) => {
  const existing = await Product.findById(id);
  if (!existing) throw ApiError.notFound("NOT_FOUND", "Product not found");
  if (existing.isTest && body.status === "Active") {
    throw ApiError.badRequest("TEST_PRODUCT", "Test Mode products can't be made visible to customers.");
  }
  assertPriceWithinMrp(body.mrp ?? existing.mrp, body.salePrice ?? existing.salePrice);
  const patch = {};
  if (body.name !== undefined) patch.name = body.name;
  if (body.brand !== undefined) patch.brand = body.brand;
  if (body.sku !== undefined) patch.sku = body.sku;
  if (body.slug !== undefined) patch.slug = await productSlugFor({ name: body.name ?? existing.name, slug: body.slug }, id);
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
  if (body.images !== undefined) {
    patch.images = body.images;
    // The thumbnail follows the first image unless one is named explicitly —
    // removing every image used to leave the old thumbnail on the app.
    patch.thumbnail = body.imageUrl ?? body.images[0] ?? null;
  } else if (body.imageUrl !== undefined) {
    patch.thumbnail = body.imageUrl;
  }

  let cat = null;
  if (body.category !== undefined) {
    const resolved = await resolveCategory(body.category);
    cat = resolved.cat;
    patch.categoryId = cat._id;
    if (body.subcategory === undefined) {
      // Moving to another category: keep the subcategory only if it belongs there.
      const keeps = (cat.subcategories ?? []).some((s) => s._id === existing.subcategoryId);
      patch.subcategoryId = resolved.impliedSub?._id ?? (keeps ? existing.subcategoryId : null);
    }
  }
  if (body.subcategory !== undefined) {
    if (body.subcategory === null) patch.subcategoryId = null;
    else {
      cat ??= await Category.findById(existing.categoryId).lean();
      if (!cat) {
        throw ApiError.badRequest("VALIDATION_ERROR", "Pick a category before choosing a subcategory", {
          field: "category",
        });
      }
      patch.subcategoryId = resolveSubcategory(cat, body.subcategory)._id;
    }
  }
  if (body.variants !== undefined) {
    patch.variants = body.variants.map((v) => ({
      name: v.value,
      sku: v.sku ?? null,
      salePrice: (patch.salePrice ?? existing.salePrice) + (v.priceOffset ?? 0),
      stock: v.stock ?? 0,
      type: v.type,
      value: v.value,
      priceOffset: v.priceOffset ?? 0,
    }));
  }

  Object.assign(existing, patch);
  try {
    await existing.save();
  } catch (e) {
    throw duplicateKey(e);
  }
  await writeAudit({ req, action: "product.update", resource: "product", resourceId: id, after: patch });
  return getById(id);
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

const num = (v) => {
  if (v === undefined || String(v).trim() === "") return undefined;
  const n = Number(String(v).replace(/[₹,\s]/g, ""));
  return Number.isFinite(n) ? n : Number.NaN;
};

export const importProducts = async (csvText, req) => {
  // Columns: name,brand,sku,slug,category,mrp,salePrice,stock,lowStockThreshold
  // (+ optional subcategory, description, status, weightKg, gstRate, hsnCode).
  const { headers, rows } = parseCsv(csvText);
  if (rows.length === 0) return { imported: 0, failed: 0, errors: [] };
  const col = (cols, h) => {
    const i = headers.indexOf(h);
    return i >= 0 ? cols[i]?.trim() : undefined;
  };
  let imported = 0;
  const errors = [];
  for (const { line, cols } of rows) {
    try {
      const raw = {
        name: col(cols, "name"),
        brand: col(cols, "brand"),
        sku: col(cols, "sku") || undefined,
        slug: col(cols, "slug") || undefined,
        category: col(cols, "category"),
        subcategory: col(cols, "subcategory") || undefined,
        description: col(cols, "description") || undefined,
        status: col(cols, "status") || undefined,
        mrp: num(col(cols, "mrp")),
        salePrice: num(col(cols, "salePrice")),
        stock: num(col(cols, "stock")),
        lowStockThreshold: num(col(cols, "lowStockThreshold")),
        weightKg: num(col(cols, "weightKg")),
        gstRate: num(col(cols, "gstRate")),
        hsnCode: col(cols, "hsnCode") || undefined,
      };
      // Same rules as the Add Product form.
      const body = createProductSchema.parse(raw);
      // eslint-disable-next-line no-await-in-loop
      await create(body, req);
      imported += 1;
    } catch (e) {
      const issue = e?.issues?.[0];
      errors.push({
        row: line,
        field: issue ? issue.path?.join(".") : e.field,
        message: issue ? `${issue.path?.join(".") || "row"}: ${issue.message}` : e.message,
      });
    }
  }
  return { imported, failed: errors.length, errors };
};

export { toAdminProduct };
