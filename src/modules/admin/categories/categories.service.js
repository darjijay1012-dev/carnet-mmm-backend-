import Category from "../../category/category.model.js";
import Product from "../../product/product.model.js";
import ApiError from "../../../utils/ApiError.js";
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

export const create = async (body, req) => {
  try {
    const doc = await Category.create({
      name: body.name,
      slug: body.slug,
      icon: body.icon ?? null,
      isActive: body.active ?? true,
      sortOrder: body.sortOrder ?? 0,
    });
    await writeAudit({ req, action: "category.create", resource: "category", resourceId: doc._id, after: body });
    return toCategory(doc.toObject());
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict("CONFLICT", "slug already exists");
    throw e;
  }
};

export const update = async (id, body, req) => {
  const doc = await Category.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  if (body.name !== undefined) doc.name = body.name;
  if (body.icon !== undefined) doc.icon = body.icon;
  if (body.slug !== undefined) doc.slug = body.slug;
  if (body.active !== undefined) doc.isActive = body.active;
  if (body.sortOrder !== undefined) doc.sortOrder = body.sortOrder;
  await doc.save();
  await writeAudit({ req, action: "category.update", resource: "category", resourceId: id, after: body });
  return toCategory(doc.toObject());
};

export const remove = async (id, req) => {
  const doc = await Category.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  const productsUsing = await Product.countDocuments({ categoryId: id });
  if (productsUsing > 0) {
    throw ApiError.conflict("CONFLICT", `Cannot delete: ${productsUsing} products still use this category`);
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
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  doc.subcategories.push({
    name: body.name,
    slug: body.slug,
    icon: body.icon ?? null,
    sortOrder: body.sortOrder ?? 0,
    isActive: body.active ?? true,
  });
  await doc.save();
  await writeAudit({ req, action: "subcategory.create", resource: "category", resourceId: categoryId, after: body });
  return toCategory(doc.toObject());
};

export const updateSubcategory = async (categoryId, subId, body, req) => {
  const doc = await Category.findById(categoryId);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Category not found");
  const sub = doc.subcategories.id(subId);
  if (!sub) throw ApiError.notFound("NOT_FOUND", "Subcategory not found");
  if (body.name !== undefined) sub.name = body.name;
  if (body.slug !== undefined) sub.slug = body.slug;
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
  const productsUsing = await Product.countDocuments({ subcategoryId: subId });
  if (productsUsing > 0) {
    throw ApiError.conflict("CONFLICT", `Cannot delete: ${productsUsing} products still use this subcategory`);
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
  const lines = csvText.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { imported: 0, failed: 0, errors: [] };
  const headers = lines[0].split(",").map((s) => s.trim());
  const idx = (h) => headers.indexOf(h);
  let imported = 0;
  const errors = [];
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(",");
    try {
      // eslint-disable-next-line no-await-in-loop
      await create(
        {
          name: cols[idx("name")],
          slug: cols[idx("slug")] || cols[idx("name")]?.toLowerCase().replace(/\s+/g, "-"),
          icon: cols[idx("icon")],
          sortOrder: Number(cols[idx("sortOrder")] ?? 0),
          active: cols[idx("active")] !== "false",
        },
        req,
      );
      imported += 1;
    } catch (e) {
      errors.push({ row: i + 1, message: e.message });
    }
  }
  return { imported, failed: errors.length, errors };
};
