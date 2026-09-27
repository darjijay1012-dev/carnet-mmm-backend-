import mongoose from "mongoose";
import ApiError from "../../utils/ApiError.js";
import {
  buildCursorPage,
  decodeCursor,
  encodeCursor,
} from "../../utils/pagination.js";

// Global `sanitizeFilter: true` (config/database.js) wraps raw operator objects
// in `$eq`, which breaks server-built queries. These filters are constructed
// from zod-validated scalars (never raw user JSON), so mark them trusted.
const trusted = (op) => mongoose.trusted(op);
import Product from "./product.model.js";
import Category from "../category/category.model.js";

const toCard = (p) => ({
  id: p._id,
  slug: p.slug,
  name: p.name,
  brand: p.brand,
  categoryId: p.categoryId,
  subcategoryId: p.subcategoryId,
  mrp: p.mrp,
  salePrice: p.salePrice,
  discountPercent: p.mrp > p.salePrice ? Math.round(((p.mrp - p.salePrice) / p.mrp) * 100) : 0,
  stock: p.stock,
  rating: p.rating?.average ?? 0,
  reviewCount: p.rating?.total ?? 0,
  images: p.images ?? [],
  thumbnail: p.thumbnail ?? p.images?.[0] ?? null,
  badges: p.badges ?? [],
  isNew: p.isNew ?? false,
  isOutOfStock: (p.stock ?? 0) <= 0,
  // Per unit; null = store default. The guest cart estimates delivery from it.
  weightKg: p.weightKg ?? null,
  variants: (p.variants ?? []).map((v) => ({
    id: v._id,
    name: v.name,
    salePrice: v.salePrice,
    stock: v.stock,
  })),
  tags: p.tags ?? [],
});

const sortStage = (sort) => {
  switch (sort) {
    case "price_asc":
      return { salePrice: 1, _id: 1 };
    case "price_desc":
      return { salePrice: -1, _id: 1 };
    case "newest":
      return { createdAt: -1, _id: 1 };
    case "rating":
      return { "rating.average": -1, _id: 1 };
    case "popular":
      // "Popularity" — most-sold first. Mirrors the relevance default, which
      // also ranks by salesCount, so both surface the best-selling products.
      return { salesCount: -1, _id: 1 };
    default:
      return { salesCount: -1, _id: 1 };
  }
};

const buildFilter = (q) => {
  const filter = { isActive: true };
  if (q.category) filter.categoryId = q.category;
  if (q.subcategory) filter.subcategoryId = q.subcategory;
  if (q.brand?.length) filter.brand = trusted({ $in: q.brand });
  if (q.tags?.length) filter.tags = trusted({ $in: q.tags });
  if (q.collection) filter.collections = q.collection;
  if (q.minPrice != null || q.maxPrice != null) {
    const range = {};
    if (q.minPrice != null) range.$gte = q.minPrice;
    if (q.maxPrice != null) range.$lte = q.maxPrice;
    filter.salePrice = trusted(range);
  }
  if (q.rating) filter["rating.average"] = trusted({ $gte: q.rating });
  if (q.q) filter.$text = { $search: q.q };
  return filter;
};

const buildFacets = async (baseFilter) => {
  const [brands, ratings, prices] = await Promise.all([
    Product.aggregate([
      { $match: baseFilter },
      { $group: { _id: "$brand", count: { $sum: 1 } } },
      { $sort: { count: -1 } },
      { $limit: 25 },
    ]),
    Product.aggregate([
      { $match: baseFilter },
      {
        $bucket: {
          groupBy: { $floor: "$rating.average" },
          boundaries: [1, 2, 3, 4, 5, 6],
          default: 0,
          output: { count: { $sum: 1 } },
        },
      },
    ]),
    Product.aggregate([
      { $match: baseFilter },
      {
        $bucket: {
          groupBy: "$salePrice",
          boundaries: [0, 100, 250, 500, 1000, 5000, 100000],
          default: "5000+",
          output: { count: { $sum: 1 } },
        },
      },
    ]),
  ]);
  return {
    brands: brands.map((b) => ({ value: b._id, count: b.count })),
    ratings: ratings
      .filter((r) => r._id > 0)
      .map((r) => ({ value: r._id, count: r.count })),
    priceBuckets: prices.map((p) => ({ min: p._id, count: p.count })),
  };
};

export const listProducts = async (q) => {
  const filter = buildFilter(q);
  const cursor = decodeCursor(q.cursor);
  if (cursor?._id) filter._id = trusted({ $gt: cursor._id });

  const sort = q.q ? { score: { $meta: "textScore" }, _id: 1 } : sortStage(q.sort);
  const projection = q.q ? { score: { $meta: "textScore" } } : undefined;

  const fetch = Product.find(filter, projection).sort(sort).limit(q.limit + 1).lean();
  const [docs, facets] = await Promise.all([fetch, buildFacets(buildFilter(q))]);
  const { data, page } = buildCursorPage(docs, q.limit);
  return { data: data.map(toCard), page, facets };
};

export const collections = async () => {
  const groups = [
    { key: "best_sellers", title: "Best Sellers", filter: { isActive: true }, sort: { salesCount: -1 } },
    { key: "new_arrivals", title: "New Arrivals", filter: { isActive: true, isNew: true }, sort: { createdAt: -1 } },
    {
      key: "back_to_school",
      title: "Back to School",
      filter: { isActive: true, collections: "back_to_school" },
      sort: { salesCount: -1 },
    },
  ];
  const results = await Promise.all(
    groups.map(async (g) => {
      const docs = await Product.find(g.filter).sort(g.sort).limit(8).lean();
      return { key: g.key, title: g.title, products: docs.map(toCard) };
    }),
  );
  return { collections: results };
};

export const getProduct = async (id) => {
  const p = await Product.findOne({ $or: [{ _id: id }, { slug: id }], isActive: true }).lean();
  if (!p) throw ApiError.notFound("PRODUCT_NOT_FOUND");

  const category = p.categoryId ? await Category.findById(p.categoryId).lean() : null;
  const breadcrumb = [{ id: "home", label: "Home", link: "/" }];
  if (category) {
    breadcrumb.push({ id: category._id, label: category.name, link: `/categories/${category.slug}` });
    if (p.subcategoryId) {
      const sub = category.subcategories?.find((s) => s._id === p.subcategoryId);
      if (sub) breadcrumb.push({ id: sub._id, label: sub.name, link: `/categories/${category.slug}/${sub.slug}` });
    }
  }

  const related = p.relatedProductIds?.length
    ? await Product.find({ _id: trusted({ $in: p.relatedProductIds }), isActive: true }).limit(8).lean()
    : await Product.find({
        categoryId: p.categoryId,
        _id: trusted({ $ne: p._id }),
        isActive: true,
      })
        .sort({ salesCount: -1 })
        .limit(8)
        .lean();

  return {
    ...toCard(p),
    description: p.description,
    specifications: p.specifications,
    features: p.features,
    relatedProducts: related.map(toCard),
    breadcrumb,
    freeShippingAt: p.freeShippingAt,
    returnPolicyDays: p.returnPolicyDays,
  };
};

export const getRelated = async (id) => {
  const p = await Product.findOne({ $or: [{ _id: id }, { slug: id }] }).lean();
  if (!p) throw ApiError.notFound("PRODUCT_NOT_FOUND");
  const related = await Product.find({
    categoryId: p.categoryId,
    _id: trusted({ $ne: p._id }),
    isActive: true,
  })
    .sort({ salesCount: -1 })
    .limit(8)
    .lean();
  return { data: related.map(toCard) };
};

export const getRatingBreakdown = async (id) => {
  const p = await Product.findOne({ $or: [{ _id: id }, { slug: id }] })
    .select("rating")
    .lean();
  if (!p) throw ApiError.notFound("PRODUCT_NOT_FOUND");
  return {
    average: p.rating?.average ?? 0,
    total: p.rating?.total ?? 0,
    buckets: p.rating?.buckets ?? { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 },
  };
};

export { toCard as productToCard, encodeCursor };
