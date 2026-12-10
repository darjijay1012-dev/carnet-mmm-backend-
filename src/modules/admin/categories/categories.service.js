import Category from "../../category/category.model.js";
import Product from "../../product/product.model.js";
import ApiError from "../../../utils/ApiError.js";
import { parseCsv } from "../../../utils/csv.js";
import { exactNameRegex, slugify, uniqueSlug } from "../../../utils/slug.js";
import { writeAudit } from "../models/auditLog.model.js";

const toSubcategory = (s, productCount = 0) => ({
  id: s._id,
  name: s.name,
  slug: s.slug,
  productCount,
  active: s.isActive ?? true,
  sortOrder: s.sortOrder ?? 0,
  icon: s.icon ?? null,
});

const toCategory = (c, counts = {}) => ({
  id: c._id,
  name: c.name,
  icon: c.icon ?? null,
  slug: c.slug,
  productCount: counts.categories?.[c._id] ?? 0,
  active: c.isActive,
  sortOrder: c.sortOrder ?? 0,
  subcategories: (c.subcategories ?? []).map((s) =>
    toSubcategory(s, counts.subcategories?.[s._id] ?? 0),
  ),
});

const buildCounts = async () => {
  const rows = await Product.aggregate([
    { $match: { isActive: true } },
    {
      $group: {
        _id: { c: "$categoryId", s: "$subcategoryId" },
        count: { $sum: 1 },
      },
    },
  ]);
  const categories = {};
  const subcategories = {};
  for (const r of rows) {
    categories[r._id.c] = (categories[r._id.c] ?? 0) + r.count;
    if (r._id.s) subcategories[r._id.s] = (subcategories[r._id.s] ?? 0) + r.count;
  }
  return { categories, subcategories };
};

export const list = async () => {
  const [cats, counts] = await Promise.all([Category.find().sort({ sortOrder: 1, name: 1 }).lean(), buildCounts()]);
  return cats.map((c) => toCategory(c, counts));
};

// ── slug / name helpers ─────────────────────────────────────────────────────

/** A slug the operator typed, made URL-safe. Rejects one with nothing usable. */
const cleanSlug = (raw) => {
  const s = slugify(raw);
  if (!s) throw ApiError.badRequest("VALIDATION_ERROR", "Slug must contain letters or numbers", { field: "slug" });
  return s;
};

/** Parent-category slug: the operator's (must be free) or one derived from the name. */
const categorySlugFor = async ({ name, slug }, excludeId = null) => {
  const taken = async (candidate) =>
    Boolean(await Category.exists({ slug: candidate, ...(excludeId ? { _id: { $ne: excludeId } } : {}) }));
  if (slug === undefined) return uniqueSlug(name, taken, { fallback: "category" });
  const wanted = cleanSlug(slug);
  if (await taken(wanted)) {
    throw ApiError.conflict("CONFLICT", `The URL slug "${wanted}" is already used by another category`, { field: "slug" });
  }
  return wanted;
};

/**
 * Products pick their category by name in the admin, and the product API
 * resolves a category by id, name or slug — two parents with the same name
 * would make that ambiguous, so names are unique (case-insensitive).
 */
const assertCategoryNameFree = async (name, excludeId = null) => {
  const clash = await Category.findOne({
    name: exactNameRegex(name),
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
  }).lean();
  if (clash) {
    throw ApiError.conflict("CONFLICT", `A category named "${clash.name}" already exists`, { field: "name" });
  }
};

const sameName = (a, b) => String(a ?? "").trim().toLowerCase() === String(b ?? "").trim().toLowerCase();

const assertSubcategoryNameFree = (doc, name, excludeSubId = null) => {
  const clash = (doc.subcategories ?? []).find((s) => s._id !== excludeSubId && sameName(s.name, name));
  if (clash) {
    throw ApiError.conflict("CONFLICT", `"${doc.name}" already has a subcategory named "${clash.name}"`, {
      field: "name",
    });
  }
};

/** Subcategory slug, unique within its parent. */
const subcategorySlugFor = async (doc, { name, slug }, excludeSubId = null) => {
  const taken = (candidate) =>
    (doc.subcategories ?? []).some((s) => s._id !== excludeSubId && s.slug === candidate);
  if (slug === undefined) return uniqueSlug(name, taken, { fallback: "subcategory" });
  const wanted = cleanSlug(slug);
  if (taken(wanted)) {
    throw ApiError.conflict("CONFLICT", `The URL slug "${wanted}" is already used in "${doc.name}"`, { field: "slug" });
  }
  return wanted;
};

const duplicateKey = (e) => {
  if (e?.code === 11000) {
    return ApiError.conflict("CONFLICT", "A category with this URL slug already exists", { field: "slug" });
  }
  return e;
};

// ── parent categories ───────────────────────────────────────────────────────

export const create = async (body, req) => {
  await assertCategoryNameFree(body.name);
  const slug = await categorySlugFor(body);
  try {
    const doc = await Category.create({
      name: body.name,
      slug,
      icon: body.icon ?? null,
      isActive: body.active ?? true,
      sortOrder: body.sortOrder ?? (await Category.countDocuments()),
    });
    await writeAudit({ req, action: "category.create", resource: "category", resourceId: doc._id, after: { ...body, slug } });
    return toCategory(doc.toObject());
  } catch (e) {
    throw duplicateKey(e);
  }
};

export const update = async (id, body, req) => {
  const doc = await Category.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  if (body.name !== undefined && !sameName(body.name, doc.name)) await assertCategoryNameFree(body.name, id);
  if (body.name !== undefined) doc.name = body.name;
  if (body.icon !== undefined) doc.icon = body.icon;
  // Renaming keeps the slug: app deep links and shared URLs use it.
  if (body.slug !== undefined) doc.slug = await categorySlugFor({ name: doc.name, slug: body.slug }, id);
  if (body.active !== undefined) doc.isActive = body.active;
  if (body.sortOrder !== undefined) doc.sortOrder = body.sortOrder;
  try {
    await doc.save();
  } catch (e) {
    throw duplicateKey(e);
  }
  await writeAudit({ req, action: "category.update", resource: "category", resourceId: id, after: body });
  return toCategory(doc.toObject());
};

export const remove = async (id, req) => {
  const doc = await Category.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  const productsUsing = await Product.countDocuments({ categoryId: id });
  if (productsUsing > 0) {
    throw ApiError.conflict(
      "CONFLICT",
      `Can't delete "${doc.name}": ${productsUsing} product${productsUsing === 1 ? "" : "s"} still use it. ` +
        "Move those products to another category (or delete them) first, or switch the category off instead.",
    );
  }
  await doc.deleteOne();
  await writeAudit({ req, action: "category.delete", resource: "category", resourceId: id });
  return { deleted: true };
};

export const toggle = async (id, { active }, req) => {
  const doc = await Category.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  doc.isActive = active;
  await doc.save();
  await writeAudit({ req, action: "category.toggle", resource: "category", resourceId: id, after: { active } });
  return toCategory(doc.toObject());
};

export const reorder = async ({ order }, req) => {
  await Promise.all(order.map((id, i) => Category.updateOne({ _id: id }, { $set: { sortOrder: i } })));
  await writeAudit({ req, action: "category.reorder", resource: "category", meta: { order } });
  return list();
};

export const addSubcategory = async (categoryId, body, req) => {
  const doc = await Category.findById(categoryId);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Parent category not found");
  assertSubcategoryNameFree(doc, body.name);
  const slug = await subcategorySlugFor(doc, body);
  doc.subcategories.push({
    name: body.name,
    slug,
    icon: body.icon ?? null,
    sortOrder: body.sortOrder ?? doc.subcategories.length,
    isActive: body.active ?? true,
  });
  await doc.save();
  await writeAudit({
    req,
    action: "subcategory.create",
    resource: "category",
    resourceId: categoryId,
    after: { ...body, slug },
  });
  return toCategory(doc.toObject());
};

export const updateSubcategory = async (categoryId, subId, body, req) => {
  const doc = await Category.findById(categoryId);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  const sub = doc.subcategories.id(subId);
  if (!sub) throw ApiError.notFound("NOT_FOUND", "Subcategory not found");
  if (body.name !== undefined && !sameName(body.name, sub.name)) assertSubcategoryNameFree(doc, body.name, subId);
  if (body.name !== undefined) sub.name = body.name;
  if (body.slug !== undefined) sub.slug = await subcategorySlugFor(doc, { name: sub.name, slug: body.slug }, subId);
  if (body.icon !== undefined) sub.icon = body.icon;
  if (body.sortOrder !== undefined) sub.sortOrder = body.sortOrder;
  if (body.active !== undefined) sub.isActive = body.active;
  await doc.save();
  await writeAudit({ req, action: "subcategory.update", resource: "category", resourceId: categoryId, after: { subId, ...body } });
  return toCategory(doc.toObject());
};

export const removeSubcategory = async (categoryId, subId, req) => {
  const doc = await Category.findById(categoryId);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  if (!doc.subcategories.id(subId)) throw ApiError.notFound("NOT_FOUND", "Subcategory not found");
  const productsUsing = await Product.countDocuments({ subcategoryId: subId });
  if (productsUsing > 0) {
    const subName = doc.subcategories.id(subId)?.name ?? "this subcategory";
    throw ApiError.conflict(
      "CONFLICT",
      `Can't delete "${subName}": ${productsUsing} product${productsUsing === 1 ? "" : "s"} still use it. ` +
        "Move those products to another subcategory first, or switch it off instead.",
    );
  }
  doc.subcategories = doc.subcategories.filter((s) => s._id !== subId);
  await doc.save();
  await writeAudit({ req, action: "subcategory.delete", resource: "category", resourceId: categoryId, meta: { subId } });
  return { deleted: true };
};

export const toggleSubcategory = async (categoryId, subId, { active }, req) => {
  const doc = await Category.findById(categoryId);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  const sub = doc.subcategories.id(subId);
  if (!sub) throw ApiError.notFound("NOT_FOUND", "Subcategory not found");
  sub.isActive = active;
  await doc.save();
  await writeAudit({ req, action: "subcategory.toggle", resource: "category", resourceId: categoryId, after: { subId, active } });
  return toCategory(doc.toObject());
};

export const importCsv = async (csvText, req) => {
  const { headers, rows } = parseCsv(csvText);
  if (rows.length === 0) return { imported: 0, failed: 0, errors: [] };
  const idx = (h) => headers.indexOf(h);
  const col = (cols, h) => (idx(h) >= 0 ? cols[idx(h)]?.trim() : undefined);
  let imported = 0;
  const errors = [];
  for (const { line, cols } of rows) {
    try {
      const name = col(cols, "name");
      if (!name) throw ApiError.badRequest("VALIDATION_ERROR", "name is required", { field: "name" });
      const sortOrder = Number.parseInt(col(cols, "sortOrder") ?? "", 10);
      // eslint-disable-next-line no-await-in-loop
      await create(
        {
          name,
          slug: col(cols, "slug") || undefined,
          icon: col(cols, "icon") || undefined,
          sortOrder: Number.isFinite(sortOrder) ? sortOrder : undefined,
          active: col(cols, "active")?.toLowerCase() !== "false",
        },
        req,
      );
      imported += 1;
    } catch (e) {
      errors.push({ row: line, field: e.field, message: e.message });
    }
  }
  return { imported, failed: errors.length, errors };
};
