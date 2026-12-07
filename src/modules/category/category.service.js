import ApiError from "../../utils/ApiError.js";
import Category from "./category.model.js";
import Product from "../product/product.model.js";
import { ttlCache } from "../../utils/ttlCache.js";

const subWithCount = async (cat) => {
  const subIds = cat.subcategories.map((s) => s._id);
  const counts = await Product.aggregate([
    { $match: { categoryId: cat._id, subcategoryId: { $in: subIds }, isActive: true } },
    { $group: { _id: "$subcategoryId", count: { $sum: 1 } } },
  ]);
  const byId = Object.fromEntries(counts.map((c) => [c._id, c.count]));
  return cat.subcategories
    .map((s) => ({
      id: s._id,
      slug: s.slug,
      name: s.name,
      icon: s.icon,
      productCount: byId[s._id] ?? 0,
    }))
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name));
};

const buildCard = async (cat) => {
  const productCount = await Product.countDocuments({ categoryId: cat._id, isActive: true });
  const subcategories = await subWithCount(cat);
  return {
    id: cat._id,
    slug: cat.slug,
    name: cat.name,
    icon: cat.icon,
    tint: cat.tint,
    productCount,
    subcategories,
  };
};

/**
 * Every active category with its product and per-subcategory counts.
 *
 * Two queries total. This used to call buildCard per category (a count plus an
 * aggregate each, so 1 + 2N database round trips), which made the home screen's
 * category strip the slowest call in the app. Output is identical to buildCard.
 */
const loadCategories = async () => {
  const cats = await Category.find({ isActive: true }).sort({ sortOrder: 1, name: 1 }).lean();
  if (!cats.length) return [];

  const counts = await Product.aggregate([
    { $match: { categoryId: { $in: cats.map((c) => c._id) }, isActive: true } },
    { $group: { _id: { c: "$categoryId", s: "$subcategoryId" }, count: { $sum: 1 } } },
  ]);
  const totals = new Map(); // categoryId → active products in it
  const perSub = new Map(); // `${categoryId}:${subcategoryId}` → count
  for (const { _id, count } of counts) {
    const c = String(_id.c);
    totals.set(c, (totals.get(c) ?? 0) + count);
    if (_id.s != null) perSub.set(`${c}:${String(_id.s)}`, count);
  }

  return cats.map((cat) => ({
    id: cat._id,
    slug: cat.slug,
    name: cat.name,
    icon: cat.icon,
    tint: cat.tint,
    productCount: totals.get(String(cat._id)) ?? 0,
    subcategories: (cat.subcategories ?? [])
      .map((s) => ({
        id: s._id,
        slug: s.slug,
        name: s.name,
        icon: s.icon,
        productCount: perSub.get(`${String(cat._id)}:${String(s._id)}`) ?? 0,
      }))
      // Same ordering as subWithCount (which effectively sorts by name).
      .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name)),
  }));
};

/**
 * Cached for 60 s: fetched on every app launch, changed only from the admin
 * panel, which drops the cache on write (see admin.routes.js).
 */
export const listCategories = ttlCache(60_000, loadCategories);

export const getCategoryBySlug = async (slug) => {
  const cat = await Category.findOne({ slug, isActive: true }).lean();
  if (!cat) throw ApiError.notFound("CATEGORY_NOT_FOUND");
  const card = await buildCard(cat);

  const promoted = await Product.find({ categoryId: cat._id, isActive: true })
    .sort({ "rating.average": -1, salesCount: -1 })
    .limit(8)
    .lean();

  return {
    ...card,
    breadcrumb: [
      { id: "home", label: "Home", link: "/" },
      { id: cat._id, label: cat.name, link: `/categories/${cat.slug}` },
    ],
    featuredBanner: cat.featuredBanner ?? null,
    promotedProducts: promoted.map((p) => ({
      id: p._id,
      slug: p.slug,
      name: p.name,
      brand: p.brand,
      mrp: p.mrp,
      salePrice: p.salePrice,
      thumbnail: p.thumbnail,
      rating: p.rating?.average ?? 0,
      reviewCount: p.rating?.total ?? 0,
    })),
  };
};
