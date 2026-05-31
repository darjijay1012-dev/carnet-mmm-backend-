/**
 * Demo data seeder for Carnet.
 *
 * Inserts 8 categories (with the subcategories the demo products need),
 * 5 products, and 3 coupons. Idempotent: anything that already exists
 * (matched by category slug, product SKU, or coupon code) is skipped.
 *
 *   npm run seed
 *
 * NOTE: the task brief used a few field names that differ from the real
 * Mongoose schemas. This script maps them to the actual schema fields:
 *   category        -> categoryId         (resolved from seeded categories)
 *   subcategory     -> subcategoryId      (resolved from seeded subcategories)
 *   isBestSeller    -> bestSeller
 *   isFeatured      -> featured
 *   isNewArrival    -> newArrival / isNew
 *   rating (number) -> rating.average
 *   reviewCount     -> rating.total
 *   coupon.discountType "percentage"/"flat" -> type "percent"/"flat"
 *   coupon.discountValue -> value
 *   coupon.minOrderValue -> minOrder
 *   coupon.expiryDate    -> expiresAt
 * A `slug` (products + categories) and `title` (coupons) are required by the
 * schema and are derived here.
 */
import mongoose from "mongoose";
import env from "../src/config/env.js";
import Category from "../src/modules/category/category.model.js";
import Product from "../src/modules/product/product.model.js";
import Coupon from "../src/modules/coupon/coupon.model.js";

const slugify = (s) =>
  s
    .toLowerCase()
    .trim()
    .replace(/&/g, "and")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");

// ── Categories (8) ────────────────────────────────────────────────────────
// Subcategories are attached where the demo products reference them so that
// products can resolve a real subcategoryId.
const CATEGORIES = [
  { name: "School Stationery", subcategories: ["Notebooks", "Pens"] },
  { name: "Office Supplies", subcategories: [] },
  { name: "Paper Products", subcategories: ["A4 Copier"] },
  { name: "Art & Craft", subcategories: ["Watercolours", "Colour Pencils"] },
  { name: "Computer Accessories", subcategories: [] },
  { name: "Books & Diaries", subcategories: [] },
  { name: "Gift & Packaging", subcategories: [] },
  { name: "Bulk / Wholesale", subcategories: [] },
];

// ── Products (5) ──────────────────────────────────────────────────────────
const PRODUCTS = [
  {
    name: "Classmate Spiral Notebook A5",
    brand: "Classmate",
    category: "School Stationery",
    subcategory: "Notebooks",
    mrp: 120,
    salePrice: 85,
    stock: 50,
    sku: "CLM-NB-A5-001",
    isActive: true,
    isBestSeller: true,
    isFeatured: true,
    isNewArrival: false,
    rating: 4.2,
    reviewCount: 0,
    images: ["https://images.unsplash.com/photo-1544716278-ca5e3f4abd8c?w=400&q=80"],
    description: "Premium quality spiral notebook with 200 ruled pages. Perfect for students.",
    tags: ["notebook", "school", "stationery", "classmate"],
  },
  {
    name: "Reynolds 045 Carbure Pen Pack of 10",
    brand: "Reynolds",
    category: "School Stationery",
    subcategory: "Pens",
    mrp: 200,
    salePrice: 140,
    stock: 100,
    sku: "REY-PEN-045-010",
    isActive: true,
    isBestSeller: true,
    isFeatured: false,
    isNewArrival: false,
    rating: 4.5,
    reviewCount: 0,
    images: ["https://images.unsplash.com/photo-1583485088034-697b5bc54ccd?w=400&q=80"],
    description: "Smooth writing ball point pens. Pack of 10 blue pens.",
    tags: ["pen", "ballpoint", "school", "reynolds"],
  },
  {
    name: "JK Copier A4 Paper 500 Sheets",
    brand: "JK Copier",
    category: "Paper Products",
    subcategory: "A4 Copier",
    mrp: 350,
    salePrice: 299,
    stock: 30,
    sku: "JKC-A4-500-001",
    isActive: true,
    isBestSeller: false,
    isFeatured: false,
    isNewArrival: false,
    rating: 4.3,
    reviewCount: 0,
    images: ["https://images.unsplash.com/photo-1568602471122-7832951cc4c5?w=400&q=80"],
    description: "High quality A4 copier paper, 75 GSM, 500 sheets per ream.",
    tags: ["paper", "a4", "copier", "jk", "office"],
  },
  {
    name: "Camel Student Watercolour 12 Shades",
    brand: "Camel",
    category: "Art & Craft",
    subcategory: "Watercolours",
    mrp: 180,
    salePrice: 149,
    stock: 25,
    sku: "CAM-WC-12-001",
    isActive: true,
    isBestSeller: false,
    isFeatured: false,
    isNewArrival: true,
    rating: 4.1,
    reviewCount: 0,
    images: ["https://images.unsplash.com/photo-1513364776144-60967b0f800f?w=400&q=80"],
    description: "Vibrant watercolour set with 12 bright shades. Ideal for students and beginners.",
    tags: ["watercolour", "art", "craft", "camel", "painting"],
  },
  {
    name: "Faber-Castell Colour Pencils 24",
    brand: "Faber-Castell",
    category: "Art & Craft",
    subcategory: "Colour Pencils",
    mrp: 450,
    salePrice: 320,
    stock: 15,
    sku: "FAB-CP-24-001",
    isActive: true,
    isBestSeller: false,
    isFeatured: true,
    isNewArrival: false,
    rating: 4.7,
    reviewCount: 0,
    images: ["https://images.unsplash.com/photo-1513542789411-b6a5d4f31634?w=400&q=80"],
    description: "Premium colour pencils with 24 vibrant shades. Smooth pigment, break-resistant.",
    tags: ["colour pencils", "art", "faber castell", "drawing"],
  },
];

// ── Coupons (3) ───────────────────────────────────────────────────────────
const COUPONS = [
  {
    code: "WELCOME10",
    discountType: "percentage",
    discountValue: 10,
    minOrderValue: 200,
    maxDiscount: 50,
    usageLimit: 1000,
    usedCount: 0,
    expiryDate: "2026-12-31",
    isActive: true,
    description: "10% off on your first order",
  },
  {
    code: "FLAT50",
    discountType: "flat",
    discountValue: 50,
    minOrderValue: 499,
    maxDiscount: 50,
    usageLimit: 500,
    usedCount: 0,
    expiryDate: "2026-12-31",
    isActive: true,
    description: "Flat ₹50 off on orders above ₹499",
  },
  {
    code: "BULK20",
    discountType: "percentage",
    discountValue: 20,
    minOrderValue: 1000,
    maxDiscount: 200,
    usageLimit: 200,
    usedCount: 0,
    expiryDate: "2026-12-31",
    isActive: true,
    description: "20% off on bulk orders above ₹1000",
  },
];

const COUPON_TYPE_MAP = { percentage: "percent", flat: "flat" };

async function seedCategories() {
  let created = 0;
  let skipped = 0;
  const byName = new Map();

  for (let i = 0; i < CATEGORIES.length; i += 1) {
    const c = CATEGORIES[i];
    const slug = slugify(c.name);
    let doc = await Category.findOne({ slug });
    if (doc) {
      skipped += 1;
    } else {
      doc = await Category.create({
        name: c.name,
        slug,
        sortOrder: i,
        isActive: true,
        subcategories: c.subcategories.map((name, j) => ({
          name,
          slug: slugify(name),
          sortOrder: j,
          isActive: true,
        })),
      });
      created += 1;
    }
    byName.set(c.name, doc);
  }

  console.log(`Categories: ${created} inserted, ${skipped} skipped (already existed).`);
  return byName;
}

async function seedProducts(categoryByName) {
  let created = 0;
  let skipped = 0;

  for (const p of PRODUCTS) {
    const existing = await Product.findOne({ sku: p.sku });
    if (existing) {
      skipped += 1;
      continue;
    }

    const cat = categoryByName.get(p.category);
    if (!cat) {
      console.warn(`  ! Skipping "${p.name}" — category "${p.category}" not found.`);
      continue;
    }
    const sub = (cat.subcategories ?? []).find((s) => s.name === p.subcategory);

    await Product.create({
      slug: slugify(p.name),
      name: p.name,
      brand: p.brand,
      description: p.description,
      categoryId: cat._id,
      subcategoryId: sub?._id ?? null,
      mrp: p.mrp,
      salePrice: p.salePrice,
      stock: p.stock,
      isActive: p.isActive,
      sku: p.sku,
      featured: p.isFeatured,
      bestSeller: p.isBestSeller,
      newArrival: p.isNewArrival,
      isNew: p.isNewArrival,
      images: p.images,
      thumbnail: p.images?.[0] ?? null,
      rating: { average: p.rating, total: p.reviewCount },
      tags: p.tags,
    });
    created += 1;
  }

  console.log(`Products: ${created} inserted, ${skipped} skipped (already existed).`);
}

async function seedCoupons() {
  let created = 0;
  let skipped = 0;

  for (const c of COUPONS) {
    const code = c.code.toUpperCase();
    const existing = await Coupon.findOne({ code });
    if (existing) {
      skipped += 1;
      continue;
    }
    await Coupon.create({
      code,
      title: c.description,
      description: c.description,
      type: COUPON_TYPE_MAP[c.discountType] ?? "percent",
      value: c.discountValue,
      minOrder: c.minOrderValue,
      maxDiscount: c.maxDiscount,
      usageLimit: c.usageLimit,
      usedCount: c.usedCount,
      expiresAt: new Date(c.expiryDate),
      isActive: c.isActive,
    });
    created += 1;
  }

  console.log(`Coupons: ${created} inserted, ${skipped} skipped (already existed).`);
}

async function main() {
  console.log(`Connecting to MongoDB: ${env.MONGO_URI}`);
  await mongoose.connect(env.MONGO_URI);
  console.log("Connected.\n");

  const categoryByName = await seedCategories();
  await seedProducts(categoryByName);
  await seedCoupons();

  const [productCount, categoryCount, couponCount] = await Promise.all([
    Product.countDocuments(),
    Category.countDocuments(),
    Coupon.countDocuments(),
  ]);
  console.log(
    `\nTotals in DB now → products: ${productCount}, categories: ${categoryCount}, coupons: ${couponCount}`,
  );

  await mongoose.disconnect();
  console.log("Done. Disconnected.");
}

main().catch(async (err) => {
  console.error("Seed failed:", err);
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
});
