import Product from "../../product/product.model.js";
import Category from "../../category/category.model.js";
import ApiError from "../../../utils/ApiError.js";
import logger from "../../../config/logger.js";
import { csvRow, decodeCsvBuffer, detectDelimiter, parseCsv } from "../../../utils/csv.js";
import { isStorageConfigured, publicUrlFor } from "../../../services/s3.service.js";
import { fetchRemoteImage, normalizeImageLink } from "../../../services/remoteImage.service.js";
import ImportedImage from "../models/importedImage.model.js";
import { writeAudit } from "../models/auditLog.model.js";
import { storeImageBuffer } from "../uploads/uploads.service.js";
import { createProductSchema, updateProductSchema } from "./products.validation.js";
import { buildListFilter, create, resolveSubcategory, update } from "./products.service.js";
import { describeIssue } from "../admin.error.js";
import { hasChoices, isChoice, optionGroupsOf } from "../../product/variants.js";

/**
 * Product CSV import and export.
 *
 * One format both ways: the template, the export and the import all use the
 * columns below, so an export can be edited in a spreadsheet and imported
 * back. A row that names an existing product (its `id`, or its `sku`) updates
 * that product — only the cells that are filled in; any other row creates a
 * product. Images come from links (downloaded and stored on our storage) or
 * from image files attached in the import window (`imageMap`).
 *
 * A product that comes in sizes or colours keeps its stock (and often its
 * photos and prices) per size or colour, which one row cannot describe. Such a
 * row still updates everything else; what it leaves alone is said in its note.
 *
 * `dryRun` checks every row the same way and reports what would happen,
 * without saving or downloading anything.
 */

export const MAX_ROWS = 2000;
export const MAX_IMAGES_PER_PRODUCT = 8;
const DOWNLOAD_CONCURRENCY = 4;

/** Column order of the template and the export. */
export const PRODUCT_CSV_COLUMNS = [
  "name",
  "brand",
  "category",
  "subcategory",
  "mrp",
  "salePrice",
  "stock",
  "sku",
  "description",
  "images",
  "status",
  "lowStockThreshold",
  "weightKg",
  "gstRate",
  "hsnCode",
  "featured",
  "bestSeller",
  "newArrival",
  "tags",
  "slug",
];

const REQUIRED_FOR_NEW = ["name", "brand", "category", "mrp", "salePrice"];

const LABEL = {
  id: "id",
  name: "name",
  brand: "brand",
  category: "category",
  subcategory: "subcategory",
  mrp: "MRP",
  salePrice: "sale price",
  stock: "stock",
  sku: "SKU",
  description: "description",
  images: "images",
  status: "status",
  lowStockThreshold: "low stock threshold",
  weightKg: "weight (kg)",
  gstRate: "GST rate",
  hsnCode: "HSN code",
  featured: "featured",
  bestSeller: "best seller",
  newArrival: "new arrival",
  tags: "tags",
  slug: "slug",
};

// Header text → column. Compared without case, spaces or punctuation, so
// "Sale Price (₹)", "sale_price" and "salePrice" are the same column.
const ALIASES = {
  id: ["id", "productid"],
  name: ["name", "productname", "title", "itemname"],
  brand: ["brand", "brandname", "make"],
  category: ["category", "categoryname"],
  subcategory: ["subcategory", "subcategoryname", "subcat"],
  mrp: ["mrp", "maxretailprice", "mrprs"],
  salePrice: ["saleprice", "price", "sellingprice", "offerprice", "sp", "salepricers"],
  stock: ["stock", "stockqty", "qty", "quantity", "stockquantity", "inventory"],
  sku: ["sku", "skucode", "productcode", "itemcode"],
  description: ["description", "details", "productdescription"],
  images: ["images", "image", "imageurl", "imageurls", "imagelink", "imagelinks", "photos", "photo", "pictures", "picture"],
  status: ["status", "visibility"],
  lowStockThreshold: ["lowstockthreshold", "lowstock", "lowstockalert", "threshold", "reorderlevel"],
  weightKg: ["weightkg", "weight", "weightinkg"],
  gstRate: ["gstrate", "gst", "gstpercent", "taxrate"],
  hsnCode: ["hsncode", "hsn"],
  featured: ["featured"],
  bestSeller: ["bestseller"],
  newArrival: ["newarrival", "new"],
  tags: ["tags", "keywords"],
  slug: ["slug", "urlslug"],
};
const HEADER_TO_KEY = new Map(Object.entries(ALIASES).flatMap(([key, names]) => names.map((n) => [n, key])));
const squash = (h) => String(h ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
const EXTRA_IMAGE_COLUMN = /^(image|photo|picture|img)(url|link)?\d+$/; // "Image 1", "image_2_url"…

const fail = (field, message) => Object.assign(new Error(message), { field });

/** A row's error as { field, message }; Zod errors become one readable sentence. */
const rowError = (e) => {
  const issue = e?.issues?.[0];
  if (issue) return { field: issue.path?.join(".") || null, message: describeIssue(issue) };
  return { field: e?.field ?? null, message: e?.message || "This row couldn't be saved" };
};

// ── cell parsing ────────────────────────────────────────────────────────────

const parseNumber = (key, value) => {
  const cleaned = value.replace(/₹|rs\.?|inr|kg|%|,|\s/gi, "");
  const n = Number(cleaned);
  if (cleaned === "" || !Number.isFinite(n)) throw fail(key, `${LABEL[key]} must be a number (found "${value}")`);
  return n;
};

const TRUE_WORDS = new Set(["yes", "y", "true", "1", "on"]);
const FALSE_WORDS = new Set(["no", "n", "false", "0", "off"]);
const parseFlag = (key, value) => {
  const v = value.toLowerCase();
  if (TRUE_WORDS.has(v)) return true;
  if (FALSE_WORDS.has(v)) return false;
  throw fail(key, `${LABEL[key]} must be yes or no (found "${value}")`);
};

const parseStatus = (value) => {
  const v = value.toLowerCase();
  if (["active", "live", "published", "visible", "show"].includes(v)) return "Active";
  if (["draft", "hidden", "inactive", "hide"].includes(v)) return "Draft";
  if (v === "out of stock") throw fail("status", 'status must be Active or Draft; for out of stock, set stock to 0');
  throw fail("status", `status must be Active or Draft (found "${value}")`);
};

const splitList = (value) =>
  [...new Set(value.split(/\s*[|;,\n]\s*/).map((t) => t.trim()).filter(Boolean))];

// Image cells: separated by | ; or new lines; a comma only before another link
// (image CDNs such as Cloudinary use commas inside their URLs).
const splitImages = (value) =>
  value
    .split(/\s*[|;\n]\s*|,\s*(?=https?:\/\/|www\.)/i)
    .map((t) => t.trim())
    .filter(Boolean);

const looksLikeScientific = (v) => /^\d+(\.\d+)?e\+\d+$/i.test(v);

const DOMAIN_PATH = /^[a-z0-9-]+(\.[a-z0-9-]+)+\//i;
const fileNameOf = (token) => token.split(/[\\/]/).pop().trim().toLowerCase();

// ── import ──────────────────────────────────────────────────────────────────

const storagePrefix = () => {
  try {
    return isStorageConfigured() ? publicUrlFor("") : "https://example.invalid/";
  } catch {
    return null;
  }
};

/** Runs `fn` over `items` with at most `limit` running at once. */
const mapLimit = async (items, limit, fn) => {
  const out = new Array(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next;
      next += 1;
      // eslint-disable-next-line no-await-in-loop
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
};

const parseJsonField = (raw, fallback) => {
  if (raw === undefined || raw === null || raw === "") return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    throw ApiError.badRequest("VALIDATION_ERROR", "The attached image list could not be read; try again");
  }
};

/** Text of the uploaded file, refusing spreadsheets that aren't CSV. */
const readCsvFile = (file) => {
  if (!file?.buffer?.length) {
    throw ApiError.badRequest("VALIDATION_ERROR", "Choose a CSV file to import", { field: "file" });
  }
  const b = file.buffer;
  const isZip = b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;
  const isOldXls = b[0] === 0xd0 && b[1] === 0xcf && b[2] === 0x11 && b[3] === 0xe0;
  if (isZip || isOldXls) {
    throw ApiError.badRequest(
      "UNSUPPORTED_FILE",
      "This is an Excel file, not a CSV. In Excel choose File → Save As → \"CSV UTF-8 (Comma delimited)\" and import that file.",
      { field: "file" },
    );
  }
  return decodeCsvBuffer(b);
};

/**
 * @param {{ file: { buffer: Buffer }, dryRun?: boolean|string, imageMap?: object|string, imageFiles?: string[]|string }} input
 * @param req  the admin request (audit)
 * @param {{ fetchImage?: Function, storeImage?: Function }} deps  overridable for tests
 */
export const importProducts = async (input, req, deps = {}) => {
  const fetchImage = deps.fetchImage ?? fetchRemoteImage;
  const storeImage = deps.storeImage ?? storeImageBuffer;
  const dryRun = input.dryRun === true || input.dryRun === "true" || input.dryRun === "1";

  // Attached image files: name → stored URL (real import) or just names (check).
  const imageMap = new Map(
    Object.entries(parseJsonField(input.imageMap, {})).map(([name, url]) => [fileNameOf(name), String(url)]),
  );
  for (const name of parseJsonField(input.imageFiles, [])) {
    if (!imageMap.has(fileNameOf(name))) imageMap.set(fileNameOf(name), null);
  }

  const text = readCsvFile(input.file);
  const { headers, rows } = parseCsv(text, { delimiter: detectDelimiter(text) });
  if (headers.length === 0 || rows.length === 0) {
    return emptyResult(dryRun, headers, "The file has no product rows under the header row");
  }
  if (rows.length > MAX_ROWS) {
    throw ApiError.badRequest(
      "TOO_MANY_ROWS",
      `The file has ${rows.length} rows; import at most ${MAX_ROWS} at a time (split it into several files).`,
    );
  }

  // Header row → columns.
  const warnings = [];
  const colIndex = {};
  const imageCols = [];
  headers.forEach((h, i) => {
    const key = HEADER_TO_KEY.get(squash(h));
    if (key === "images") imageCols.push(i);
    else if (key) {
      if (colIndex[key] === undefined) colIndex[key] = i;
      else warnings.push(`Column "${h}" repeats "${headers[colIndex[key]]}"; only the first one is used.`);
    } else if (EXTRA_IMAGE_COLUMN.test(squash(h))) imageCols.push(i);
    // "error" is the column the admin adds to the "rows with errors" file.
    else if (h.trim() && !["error", "errors"].includes(squash(h))) {
      warnings.push(`Column "${h}" isn't a product field and was ignored.`);
    }
  });
  const hasIdentity = colIndex.id !== undefined || colIndex.sku !== undefined;
  const missingForNew = REQUIRED_FOR_NEW.filter((k) => colIndex[k] === undefined);
  if (missingForNew.length === REQUIRED_FOR_NEW.length && !hasIdentity) {
    throw ApiError.badRequest(
      "VALIDATION_ERROR",
      `The first row must be the column names. Expected at least: ${REQUIRED_FOR_NEW.join(", ")} (or id / sku to update existing products). Download the template to start from.`,
      { field: "file" },
    );
  }

  const cell = (cols, key) => {
    const i = colIndex[key];
    return i === undefined ? "" : String(cols[i] ?? "").trim();
  };

  // Existing products the rows name, fetched in two queries.
  const ids = [...new Set(rows.map((r) => cell(r.cols, "id")).filter(Boolean))];
  const skus = [...new Set(rows.map((r) => cell(r.cols, "sku")).filter(Boolean))];
  const [byIdDocs, bySkuDocs, byChoiceDocs, categories] = await Promise.all([
    ids.length ? Product.find({ _id: { $in: ids }, isTest: { $ne: true } }).lean() : [],
    skus.length ? Product.find({ sku: { $in: skus }, isTest: { $ne: true } }).lean() : [],
    skus.length ? Product.find({ "variants.sku": { $in: skus }, isTest: { $ne: true } }).lean() : [],
    Category.find().lean(),
  ]);
  const byId = new Map(byIdDocs.map((p) => [String(p._id), p]));
  const bySku = new Map();
  for (const p of bySkuDocs) bySku.set(p.sku, [...(bySku.get(p.sku) ?? []), p]);
  // SKUs of one size or colour: { sku → "Vision Register (A4 · Red)" }.
  const choiceSkus = new Map(
    byChoiceDocs.flatMap((p) => p.variants.filter((v) => isChoice(v) && v.sku).map((v) => [v.sku, `${p.name} (${v.name})`])),
  );

  const ours = storagePrefix();
  const seenId = new Map();
  const seenSku = new Map();
  const seenNewName = new Map();
  const results = [];
  const plans = [];

  for (const { line, cols } of rows) {
    const result = { row: line, action: "error", name: cell(cols, "name") || null, sku: cell(cols, "sku") || null };
    results.push(result);
    try {
      const plan = planRow({
        line,
        cols,
        cell,
        imageCols,
        byId,
        bySku,
        choiceSkus,
        seenId,
        seenSku,
        seenNewName,
        imageMap,
        ours,
      });
      // Category / subcategory names must exist; checked against the store now.
      checkCategories(plan, categories);
      result.action = plan.existing ? "update" : "create";
      result.productId = plan.existing?._id ?? null;
      if (plan.existing) result.name = plan.body.name ?? plan.existing.name;
      if (plan.note) result.note = plan.note;
      plans.push({ plan, result });
    } catch (e) {
      Object.assign(result, rowError(e));
      result.values = cols;
    }
  }

  const remoteLinks = [...new Set(plans.flatMap(({ plan }) => plan.images?.filter((i) => i.link).map((i) => i.link) ?? []))];
  const referencedFiles = [
    ...new Set(plans.flatMap(({ plan }) => plan.images?.filter((i) => i.file).map((i) => i.file) ?? [])),
  ];

  if (dryRun) return summarise({ dryRun, headers, results, warnings, remoteLinks, referencedFiles });

  // Download every distinct link once (a stored copy from an earlier import is reused).
  const downloaded = new Map();
  let reused = 0;
  await mapLimit(remoteLinks, DOWNLOAD_CONCURRENCY, async (link) => {
    try {
      const cached = await ImportedImage.findById(link).lean();
      if (cached?.url) {
        reused += 1;
        downloaded.set(link, { url: cached.url });
        return;
      }
      const img = await fetchImage(link);
      const stored = await storeImage({ buffer: img.buffer, mime: img.mime, purpose: "product-image" });
      downloaded.set(link, { url: stored.url });
      await ImportedImage.create({ _id: link, url: stored.url, mime: img.mime, bytes: img.buffer.length }).catch(
        () => null,
      );
    } catch (e) {
      // Storage itself failing (not set up, no permission) is the same for every
      // link: say that, not "image 1 failed" a hundred times.
      downloaded.set(link, { error: e.code?.startsWith?.("STORAGE") ? e.message : `couldn't download it: ${e.message}` });
    }
  });

  for (const { plan, result } of plans) {
    try {
      const images = plan.images ? resolveImages(plan, downloaded) : undefined;
      const body = { ...plan.body, ...(images ? { images } : {}) };
      // eslint-disable-next-line no-await-in-loop
      const saved = plan.existing
        ? await update(plan.existing._id, body, req, { categories })
        : await create(body, req, { categories });
      result.productId = saved.id;
      result.name = saved.name;
    } catch (e) {
      result.action = "error";
      Object.assign(result, rowError(e));
      result.values = plan.cols;
    }
  }

  const summary = summarise({ dryRun, headers, results, warnings, remoteLinks, referencedFiles });
  summary.images.downloaded = [...downloaded.values()].filter((d) => d.url).length - reused;
  summary.images.reused = reused;
  await writeAudit({
    req,
    action: "product.import",
    resource: "product",
    meta: { created: summary.created, updated: summary.updated, failed: summary.failed, rows: rows.length },
  }).catch((e) => logger.warn({ err: e }, "product import audit failed"));
  return summary;
};

/** What one row asks for: the product it updates (if any), the body, the images. */
const planRow = ({ line, cols, cell, imageCols, byId, bySku, choiceSkus, seenId, seenSku, seenNewName, imageMap, ours }) => {
  const id = cell(cols, "id");
  const sku = cell(cols, "sku");

  if (/^example-/i.test(sku)) {
    throw fail("sku", "This is an example row from the template; delete it before importing");
  }
  if (sku && looksLikeScientific(sku)) {
    throw fail(
      "sku",
      `Excel turned the SKU into "${sku}". Format the SKU column as Text, type the SKUs again and re-save.`,
    );
  }

  let existing = null;
  if (id) {
    if (seenId.has(id)) throw fail("id", `id ${id} is already used in row ${seenId.get(id)}`);
    seenId.set(id, line);
    existing = byId.get(id);
    if (!existing) throw fail("id", `No product has the id "${id}". Leave id empty to add a new product.`);
  }
  if (sku) {
    if (seenSku.has(sku)) throw fail("sku", `SKU ${sku} is already used in row ${seenSku.get(sku)}`);
    seenSku.set(sku, line);
    if (!existing) {
      const matches = bySku.get(sku) ?? [];
      if (matches.length > 1) {
        throw fail("sku", `SKU ${sku} belongs to ${matches.length} products; add the id column to say which one`);
      }
      existing = matches[0] ?? null;
      if (!existing && choiceSkus.has(sku)) {
        throw fail("sku", `SKU ${sku} is one of a product's sizes or colours: ${choiceSkus.get(sku)}. Change it on that product, or on the Stock page.`);
      }
    }
  }

  // Typed values of the filled-in cells.
  const body = {};
  const text = (key) => cell(cols, key);
  for (const key of ["name", "brand", "category", "subcategory", "description", "slug"]) {
    if (text(key)) body[key] = text(key);
  }
  if (sku) body.sku = sku;
  for (const key of ["mrp", "salePrice", "stock", "lowStockThreshold", "weightKg", "gstRate"]) {
    if (text(key)) body[key] = parseNumber(key, text(key));
  }
  if (text("hsnCode")) body.hsnCode = text("hsnCode").replace(/\.0+$/, "");
  if (text("status")) body.status = parseStatus(text("status"));
  for (const key of ["featured", "bestSeller", "newArrival"]) {
    if (text(key)) body[key] = parseFlag(key, text(key));
  }
  if (text("tags")) body.tags = splitList(text("tags")).slice(0, 30);

  let note = null;
  const leftAlone = [];
  if (!existing) {
    const missing = REQUIRED_FOR_NEW.filter((k) => body[k] === undefined);
    if (missing.length) {
      const what = missing.map((k) => LABEL[k]).join(", ");
      throw fail(
        missing[0],
        sku
          ? `No product has the SKU "${sku}", so this row adds a new one, and that needs: ${what}`
          : `A new product needs: ${what}`,
      );
    }
    if (!sku) {
      const key = `${body.name.toLowerCase()}|${body.brand.toLowerCase()}`;
      if (seenNewName.has(key)) note = `Same name and brand as row ${seenNewName.get(key)}: this adds a second product`;
      else seenNewName.set(key, line);
    }
    Object.assign(body, createProductSchema.parse(body));
  } else {
    if (Object.keys(body).length === 0 && !imageCols.some((i) => String(cols[i] ?? "").trim())) {
      throw fail(null, "Nothing to change: every cell after the id/SKU is empty");
    }
    const parsed = updateProductSchema.parse(body);
    for (const [k, v] of Object.entries(parsed)) if (v !== undefined && k in body) body[k] = v;
    if (hasChoices(existing) && body.stock !== undefined) {
      if (body.stock !== (existing.stock ?? 0)) leftAlone.push("stock");
      delete body.stock;
    }
    // A price changed on its own still has to fit the stored other one.
    const mrp = body.mrp ?? existing.mrp;
    const sale = body.salePrice ?? existing.salePrice;
    if (typeof mrp === "number" && typeof sale === "number" && sale > mrp) {
      throw fail("salePrice", `Sale price (${sale}) can't be more than the MRP (${mrp})`);
    }
  }

  // Images: links, stored URLs, or names of files attached in the import window.
  const tokens = imageCols.flatMap((i) => splitImages(String(cols[i] ?? "")));
  let images;
  if (tokens.length) {
    if (tokens.length > MAX_IMAGES_PER_PRODUCT) {
      throw fail("images", `A product can have at most ${MAX_IMAGES_PER_PRODUCT} images (found ${tokens.length})`);
    }
    images = tokens.map((token, n) => {
      const isLink = /^https?:\/\//i.test(token) || /^www\./i.test(token) || DOMAIN_PATH.test(token);
      if (isLink) {
        const link = normalizeImageLink(/^https?:\/\//i.test(token) ? token : `https://${token}`);
        try {
          // eslint-disable-next-line no-new
          new URL(link);
        } catch {
          throw fail("images", `Image ${n + 1} "${token}" isn't a valid link`);
        }
        return ours && link.startsWith(ours) ? { url: link, source: token } : { link, source: token };
      }
      const name = fileNameOf(token);
      if (!imageMap.has(name)) {
        throw fail(
          "images",
          `Image ${n + 1} "${token}" isn't a link, and no image file with that name was attached. Attach it in the import window, or use an https:// link.`,
        );
      }
      // Real import: the admin uploaded the file and sent its URL.
      const uploaded = imageMap.get(name);
      if (!uploaded) return { file: name, source: token };
      return ours && uploaded.startsWith(ours)
        ? { file: name, url: uploaded, source: token }
        : { file: name, link: normalizeImageLink(uploaded), source: token };
    });
    // Re-importing an export: the same images in the same order change nothing.
    if (existing && images.every((img, i) => img.url && img.url === existing.images?.[i]) && images.length === (existing.images ?? []).length) {
      images = undefined;
    }
    if (images && existing && photosComeFromColours(existing)) {
      const same = images.length === existing.images?.length && images.every((img, i) => img.source === existing.images[i]);
      if (!same) leftAlone.push("photos");
      images = undefined;
    }
  }

  if (leftAlone.length) {
    const what = leftAlone.join(" and ");
    // The SKU or id only says which product it is, so it is not a change.
    const changes = Object.keys(body).filter((k) => k !== "sku" || body.sku !== existing.sku);
    if (!changes.length && !images) {
      throw fail(
        leftAlone[0] === "photos" ? "images" : "stock",
        `This product comes in sizes or colours, each with its own ${what}. Change the ${what} on the product itself.`,
      );
    }
    note = `The ${what} stay as they are: this product comes in sizes or colours, so change them on the product itself.`;
    if (what === "stock") note = note.replace("stay as they are", "stays as it is").replace("change them", "change it");
  }

  return { line, cols, existing, body, images, note };
};

/** The app shows each colour's own photos, and lists the product with the first one's. */
const photosComeFromColours = (product) =>
  optionGroupsOf(product).some((g) => g.key === "color" && g.values.some((v) => v.images.length));

const checkCategories = (plan, categories) => {
  const { body, existing } = plan;
  let cat = null;
  if (body.category) cat = resolveCategoryNow(body.category, categories);
  if (body.subcategory) {
    const parent = cat?.cat ?? categories.find((c) => c._id === existing?.categoryId);
    if (!parent) throw fail("category", "Give the category too, so the subcategory can be found");
    resolveSubcategory(parent, body.subcategory);
  }
};

// resolveCategory is async only because it may load the categories; with them
// preloaded the lookup is synchronous, so repeat the same rule here.
const resolveCategoryNow = (ref, categories) => {
  const wanted = String(ref).trim().toLowerCase();
  const hit = (x) => x._id === ref || x.slug === ref || x.name?.toLowerCase() === wanted;
  const parent = categories.find(hit);
  if (parent) return { cat: parent };
  for (const cat of categories) {
    if ((cat.subcategories ?? []).some(hit)) return { cat };
  }
  throw fail(
    "category",
    `Category "${ref}" doesn't exist. Use one of: ${categories.map((c) => c.name).slice(0, 12).join(", ")}${categories.length > 12 ? "…" : ""}`,
  );
};

const resolveImages = (plan, downloaded) =>
  plan.images.map((img, n) => {
    if (img.url) return img.url;
    if (img.link) {
      const got = downloaded.get(img.link);
      if (!got?.url) throw fail("images", `Image ${n + 1} (${img.source}): ${got?.error ?? "couldn't download it"}`);
      return got.url;
    }
    throw fail("images", `Image ${n + 1} "${img.source}" was attached but didn't finish uploading; try again`);
  });

const summarise = ({ dryRun, headers, results, warnings, remoteLinks, referencedFiles }) => {
  const created = results.filter((r) => r.action === "create").length;
  const updated = results.filter((r) => r.action === "update").length;
  const errors = results.filter((r) => r.action === "error");
  return {
    dryRun,
    total: results.length,
    created,
    updated,
    failed: errors.length,
    // Older admin builds read these two.
    imported: dryRun ? 0 : created + updated,
    errors: errors.map((r) => ({ row: r.row, field: r.field ?? undefined, message: r.message })),
    rows: results,
    headers,
    warnings,
    images: { links: remoteLinks.length, files: referencedFiles, downloaded: 0, reused: 0 },
  };
};

const emptyResult = (dryRun, headers, warning) => ({
  dryRun,
  total: 0,
  created: 0,
  updated: 0,
  failed: 0,
  imported: 0,
  errors: [],
  rows: [],
  headers,
  warnings: [warning],
  images: { links: 0, files: [], downloaded: 0, reused: 0 },
});

// ── export ──────────────────────────────────────────────────────────────────

/** Every (non-test) product matching the list filters, in the import format. */
export const exportProducts = async (q = {}) => {
  const filter = await buildListFilter(q);
  const [docs, categories] = await Promise.all([
    Product.find(filter).sort({ name: 1 }).limit(20000).lean(),
    Category.find().lean(),
  ]);
  const catById = new Map(categories.map((c) => [c._id, c]));
  const yesNo = (v) => (v ? "yes" : "no");
  const lines = [csvRow(["id", ...PRODUCT_CSV_COLUMNS])];
  for (const p of docs) {
    const cat = catById.get(p.categoryId);
    const sub = cat?.subcategories?.find((s) => s._id === p.subcategoryId);
    lines.push(
      csvRow([
        p._id,
        p.name,
        p.brand,
        cat?.name ?? p.categoryId,
        sub?.name ?? "",
        p.mrp,
        p.salePrice,
        p.stock ?? 0,
        p.sku ?? "",
        p.description ?? "",
        (p.images?.length ? p.images : p.thumbnail ? [p.thumbnail] : []).join(" | "),
        p.isActive ? "Active" : "Draft",
        p.lowStockThreshold ?? 5,
        p.weightKg ?? "",
        p.gstRate ?? "",
        p.hsnCode ?? "",
        yesNo(p.featured),
        yesNo(p.bestSeller || (p.badges ?? []).includes("Best Seller")),
        yesNo(p.newArrival || p.isNew),
        (p.tags ?? []).join(" | "),
        p.slug,
      ]),
    );
  }
  // BOM so Excel reads ₹ and other non-ASCII text correctly.
  return { content: `﻿${lines.join("\r\n")}\r\n`, filename: `carnet-products-${new Date().toISOString().slice(0, 10)}.csv`, count: docs.length };
};
