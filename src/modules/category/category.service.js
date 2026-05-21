import ApiError from "../../utils/ApiError.js";
import Category from "./category.model.js";
import Product from "../product/product.model.js";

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

export const listCategories = async () => {
  const cats = await Category.find({ isActive: true }).sort({ sortOrder: 1, name: 1 }).lean();
  return Promise.all(cats.map(buildCard));
};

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
