import Product from "../../product/product.model.js";
import Category from "../../category/category.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination, parseSort } from "../admin.response.js";
import InventoryMovement from "../models/inventoryMovement.model.js";
import { writeAudit } from "../models/auditLog.model.js";
import { parseCsv } from "../../../utils/csv.js";
import { toAdminProduct as serviceToAdminProduct } from "../products/products.service.js";

// `productId` is the row key + the id used for stock-edit PATCHes (InventoryRow
// contract); `category` must be the name, not the raw id.
const statusOf = (p) => {
  if (!p.isActive) return "Draft";
  if ((p.stock ?? 0) <= 0) return "Out of Stock";
  if ((p.stock ?? 0) <= (p.lowStockThreshold ?? 5)) return "Low Stock";
  return "In Stock";
};

const toRow = (p, categoryName) => ({
  productId: p._id,
  id: p._id,
  name: p.name,
  brand: p.brand,
  sku: p.sku ?? null,
  category: categoryName ?? null,
  mrp: p.mrp,
  salePrice: p.salePrice,
  stock: p.stock ?? 0,
  lowStockThreshold: p.lowStockThreshold ?? 5,
  imageUrl: p.thumbnail ?? p.images?.[0] ?? null,
  status: statusOf(p),
  lastRestocked: p.lastRestockedAt ?? p.updatedAt,
  salesCount: p.salesCount ?? 0,
});

const hydrateRows = async (docs) => {
  const catIds = [...new Set(docs.map((d) => d.categoryId).filter(Boolean))];
  const cats = catIds.length ? await Category.find({ _id: { $in: catIds } }).lean() : [];
  const nameById = new Map(cats.map((c) => [c._id, c.name]));
  return docs.map((d) => toRow(d, nameById.get(d.categoryId)));
};

/** Shared by the list and the CSV export, so the export matches what's on screen. */
const buildFilter = (q = {}) => {
  // The page sends `status`; tolerate the older `tab` param too.
  const statusFilter = q.status ?? q.tab;
  const filter = { isTest: { $ne: true } }; // test products live in the Test Mode panel
  if (statusFilter === "Low Stock") {
    filter.isActive = true;
    filter.stock = { $gt: 0 };
    filter.$expr = { $lte: ["$stock", { $ifNull: ["$lowStockThreshold", 5] }] };
  } else if (statusFilter === "Out of Stock") {
    filter.stock = { $lte: 0 };
  } else if (statusFilter === "In Stock") {
    filter.isActive = true;
    filter.$expr = { $gt: ["$stock", { $ifNull: ["$lowStockThreshold", 5] }] };
  } else if (statusFilter === "Draft") {
    filter.isActive = false;
  } else if (statusFilter === "Best Sellers") {
    filter.isActive = true;
  }
  if (typeof q.search === "string" && q.search.trim()) {
    const r = new RegExp(q.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ name: r }, { brand: r }, { sku: r }];
  }
  return filter;
};

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const sort = parseSort(
    q.sort,
    { stock: "stock", name: "name", sales: "salesCount" },
    { stock: 1 },
  );
  const statusFilter = q.status ?? q.tab;
  const filter = buildFilter(q);
  const finalSort = statusFilter === "Best Sellers" ? { salesCount: -1 } : sort;
  const [docs, total] = await Promise.all([
    Product.find(filter).sort(finalSort).skip(skip).limit(limit).lean(),
    Product.countDocuments(filter),
  ]);
  return { data: await hydrateRows(docs), meta: buildMeta(page, limit, total) };
};

export const summary = async () => {
  const [totals, low, out] = await Promise.all([
    Product.aggregate([
      { $match: { isActive: true, isTest: { $ne: true } } },
      {
        $group: {
          _id: null,
          totalProducts: { $sum: 1 },
          totalStockValue: { $sum: { $multiply: ["$stock", "$salePrice"] } },
        },
      },
    ]),
    Product.countDocuments({
      isActive: true,
      isTest: { $ne: true },
      $expr: { $lte: ["$stock", { $ifNull: ["$lowStockThreshold", 5] }] },
      stock: { $gt: 0 },
    }),
    Product.countDocuments({ stock: { $lte: 0 }, isTest: { $ne: true } }),
  ]);

  return {
    totalProducts: totals[0]?.totalProducts ?? 0,
    totalStockValue: totals[0]?.totalStockValue ?? 0,
    lowStockCount: low,
    outOfStockCount: out,
  };
};

export const setStock = async (productId, { stock, reason }, req) => {
  const p = await Product.findById(productId);
  if (!p) throw ApiError.notFound("NOT_FOUND", "Product not found");
  const previousStock = p.stock;
  const delta = stock - previousStock;
  p.stock = stock;
  if (delta > 0) p.lastRestockedAt = new Date();
  await p.save();
  await InventoryMovement.create({
    productId,
    type: "restock",
    delta,
    previousStock,
    newStock: stock,
    reason,
    actorId: req?.admin?.id,
    actorName: req?.admin?.name,
  });
  await writeAudit({
    req,
    action: "inventory.set_stock",
    resource: "product",
    resourceId: productId,
    before: { stock: previousStock },
    after: { stock },
  });
  return serviceToAdminProduct(p.toObject());
};

export const adjustStock = async (productId, { delta, reason }, req) => {
  const p = await Product.findById(productId);
  if (!p) throw ApiError.notFound("NOT_FOUND", "Product not found");
  const previousStock = p.stock;
  const newStock = previousStock + delta;
  if (newStock < 0) {
    throw new ApiError(422, "INSUFFICIENT_STOCK", "Stock cannot go negative");
  }
  p.stock = newStock;
  if (delta > 0) p.lastRestockedAt = new Date();
  await p.save();
  await InventoryMovement.create({
    productId,
    type: "adjust",
    delta,
    previousStock,
    newStock,
    reason,
    actorId: req?.admin?.id,
    actorName: req?.admin?.name,
  });
  await writeAudit({
    req,
    action: "inventory.adjust",
    resource: "product",
    resourceId: productId,
    meta: { delta, reason },
  });
  return serviceToAdminProduct(p.toObject());
};

export const restockRequest = async (productId, { requestedQty, note }, req) => {
  const p = await Product.findById(productId);
  if (!p) throw ApiError.notFound("NOT_FOUND", "Product not found");
  const movement = await InventoryMovement.create({
    productId,
    type: "restock-request",
    delta: 0,
    previousStock: p.stock,
    newStock: p.stock,
    requestedQty,
    note,
    actorId: req?.admin?.id,
    actorName: req?.admin?.name,
  });
  await writeAudit({
    req,
    action: "inventory.restock_request",
    resource: "product",
    resourceId: productId,
    meta: { requestedQty, note },
  });
  return { requestId: movement._id, productId, requestedQty, note };
};

export const importCsv = async (csvText) => {
  const { headers, rows } = parseCsv(csvText);
  if (!rows.length) return { imported: 0, failed: 0, errors: [] };
  const lower = headers.map((h) => h.toLowerCase());
  const skuIdx = lower.indexOf("sku");
  const stockIdx = lower.indexOf("stock");
  if (skuIdx < 0 || stockIdx < 0) {
    return {
      imported: 0,
      failed: rows.length,
      errors: [{ row: 1, message: "The first row must name the columns, including sku and stock" }],
    };
  }
  let imported = 0;
  const errors = [];
  for (const { line, cols } of rows) {
    const sku = (cols[skuIdx] ?? "").trim();
    const raw = (cols[stockIdx] ?? "").trim().replace(/,/g, "");
    const stock = Number(raw);
    if (!sku) {
      errors.push({ row: line, field: "sku", message: "SKU is required" });
      continue;
    }
    if (raw === "" || !Number.isInteger(stock) || stock < 0) {
      errors.push({ row: line, field: "stock", message: "Stock must be a whole number, 0 or more" });
      continue;
    }
    // eslint-disable-next-line no-await-in-loop
    const r = await Product.updateOne({ sku }, { $set: { stock, lastRestockedAt: new Date() } });
    if (r.matchedCount === 0) errors.push({ row: line, field: "sku", message: `Unknown SKU "${sku}"` });
    else imported += 1;
  }
  return { imported, failed: errors.length, errors };
};

export const exportCsv = async (q = {}) => {
  const docs = await Product.find(buildFilter(q)).sort({ name: 1 }).limit(10000).lean();
  const headers = ["id", "sku", "name", "brand", "stock", "lowStockThreshold", "mrp", "salePrice"];
  const lines = [headers.join(",")];
  for (const p of docs) {
    lines.push(
      [
        p._id,
        p.sku ?? "",
        JSON.stringify(p.name),
        JSON.stringify(p.brand),
        p.stock ?? 0,
        p.lowStockThreshold ?? 5,
        p.mrp,
        p.salePrice,
      ].join(","),
    );
  }
  return { content: lines.join("\n"), filename: `inventory-${Date.now()}.csv` };
};
