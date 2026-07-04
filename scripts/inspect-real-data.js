// Read-only inspection of real users, products, categories, banners, coupons, reviews.
// Run from huseni_hub_backend folder: node scripts/inspect-real-data.js
import mongoose from "mongoose";
import dotenv from "dotenv";
dotenv.config();

const uri = process.env.MONGO_URI;
if (!uri) {
  console.error("MONGO_URI not set");
  process.exit(1);
}

const out = {};

await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
const db = mongoose.connection.db;

const collectionsToCount = [
  "users",
  "products",
  "categories",
  "coupons",
  "reviews",
  "banners",
  "zones",
  "adminusers",
  "pushnotifications",
  "orders",
  "returns",
  "settings",
  "conversations",
];

for (const c of collectionsToCount) {
  try {
    out[c] = await db.collection(c).countDocuments();
  } catch {
    out[c] = "missing";
  }
}

console.log("=== COLLECTION COUNTS ===");
console.log(JSON.stringify(out, null, 2));

// Sample real records (id + name only)
console.log("\n=== REAL USERS (up to 8) ===");
const users = await db.collection("users").find({}, { projection: { _id: 1, name: 1, phone: 1, email: 1, city: 1 } }).limit(8).toArray();
console.log(JSON.stringify(users, null, 2));

console.log("\n=== REAL PRODUCTS (up to 12) ===");
const products = await db.collection("products").find({}, { projection: { _id: 1, name: 1, brand: 1, sku: 1, salePrice: 1, mrp: 1, stock: 1, categoryId: 1, thumbnail: 1 } }).limit(12).toArray();
console.log(JSON.stringify(products, null, 2));

console.log("\n=== REAL CATEGORIES (up to 10) ===");
const cats = await db.collection("categories").find({}, { projection: { _id: 1, name: 1, slug: 1, icon: 1, isActive: 1, "subcategories._id": 1, "subcategories.name": 1, "subcategories.slug": 1 } }).limit(10).toArray();
console.log(JSON.stringify(cats, null, 2));

console.log("\n=== EXISTING COUPON CODES (up to 10) ===");
const coupons = await db.collection("coupons").find({}, { projection: { _id: 1, code: 1, title: 1, type: 1, value: 1, isActive: 1, expiresAt: 1 } }).limit(10).toArray();
console.log(JSON.stringify(coupons, null, 2));

console.log("\n=== EXISTING BANNERS (up to 6) ===");
const banners = await db.collection("banners").find({}, { projection: { _id: 1, title: 1, position: 1, active: 1 } }).limit(6).toArray();
console.log(JSON.stringify(banners, null, 2));

console.log("\n=== EXISTING REVIEWS (up to 5) ===");
const revs = await db.collection("reviews").find({}, { projection: { _id: 1, productId: 1, userId: 1, rating: 1, status: 1 } }).limit(5).toArray();
console.log(JSON.stringify(revs, null, 2));

console.log("\n=== EXISTING ADMIN USERS ===");
const admins = await db.collection("adminusers").find({}, { projection: { _id: 1, name: 1, email: 1, role: 1, active: 1 } }).limit(10).toArray();
console.log(JSON.stringify(admins, null, 2));

console.log("\n=== EXISTING ZONES ===");
const zones = await db.collection("zones").find({}, { projection: { _id: 1, letter: 1, name: 1, active: 1 } }).limit(10).toArray();
console.log(JSON.stringify(zones, null, 2));

console.log("\n=== EXISTING TEST_ ORDERS (any already imported from v1?) ===");
const testOrders = await db.collection("orders").find({ orderNumber: { $regex: /^TEST_/ } }, { projection: { _id: 1, orderNumber: 1, status: 1 } }).limit(20).toArray();
console.log(`Found ${testOrders.length} TEST_ orders already in DB`);
console.log(JSON.stringify(testOrders, null, 2));

await mongoose.disconnect();
