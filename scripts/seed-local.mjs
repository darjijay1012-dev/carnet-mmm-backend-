/**
 * Fills the LOCAL database with something to work with. Safe to run again:
 * what is already there is left alone.
 *
 *   npm run seed:local
 *
 * Signing in locally (no email is ever sent):
 *   admin panel  the login seed.admin.js creates
 *   app          the test account the API adds on first start (testMode.service.js)
 */
import { execFileSync } from "node:child_process";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { crc32, deflateSync } from "node:zlib";

if (process.env.LOCAL_FILES_PORT === undefined) {
  console.error("Start this with `npm run seed:local`.");
  process.exit(1);
}
const here = path.dirname(fileURLToPath(import.meta.url));
const node = (script) =>
  execFileSync(process.execPath, ["--import", pathToFileURL(path.join(here, "local-env.mjs")).href, path.resolve(here, script)], {
    stdio: "inherit",
  });
node("../src/modules/admin/seed.admin.js");
node("seed.js");

// ── A plain drawing of a book, so colours can be told apart at a glance ─────
const rgb = (hex) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const shade = (c, by) => c.map((v) => Math.max(0, Math.min(255, Math.round(v * by))));
const png = (w, h, at) => {
  const rows = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y += 1) for (let x = 0; x < w; x += 1) rows.set(at(x, y), y * (w * 3 + 1) + 1 + x * 3);
  const chunk = (type, data) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(body.length + 8);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), body.length + 4);
    return out;
  };
  const head = Buffer.alloc(13);
  head.writeUInt32BE(w, 0);
  head.writeUInt32BE(h, 4);
  head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk("IHDR", head), chunk("IDAT", deflateSync(rows)), chunk("IEND", Buffer.alloc(0)),
  ]);
};
const inside = (x, y, [l, t, r, b]) => x >= l && x < r && y >= t && y < b;
const TABLE = [246, 246, 248];
const front = (hex) => png(720, 800, (x, y) => {
  const c = rgb(hex);
  if (inside(x, y, [250, 210, 500, 330])) return y % 40 < 5 && inside(x, y, [280, 230, 470, 320]) ? shade(c, 0.6) : [255, 252, 240];
  if (inside(x, y, [160, 100, 200, 700])) return shade(c, 0.7);
  if (inside(x, y, [200, 100, 560, 700])) return c;
  if (inside(x, y, [560, 112, 572, 694])) return [232, 228, 214];
  return TABLE;
});
const open = (hex) => png(720, 800, (x, y) => {
  if (inside(x, y, [70, 230, 650, 570])) {
    if (Math.abs(x - 360) < 4) return shade(rgb(hex), 0.6);
    return (y - 270) % 34 < 2 && y > 260 && y < 545 && Math.abs(x - 360) > 30 && inside(x, y, [100, 0, 620, 800])
      ? [196, 208, 226] : [255, 253, 246];
  }
  return inside(x, y, [54, 214, 666, 586]) ? rgb(hex) : TABLE;
});

const { default: mongoose } = await import("mongoose");
const { default: Product } = await import("../src/modules/product/product.model.js");
const { default: Category } = await import("../src/modules/category/category.model.js");
await mongoose.connect(process.env.MONGO_URI);
const category = await Category.findOne({ slug: "books-and-diaries" }).lean();
/** Draws a book in one colour, outside and inside, and keeps the pictures. */
const photos = async (folder, name, colorHex) => {
  const images = [];
  for (const [i, draw] of [front, open].entries()) {
    const key = `products/${folder}/${name.toLowerCase()}-${i + 1}.png`;
    const file = path.resolve(here, "..", "tmp", "local-uploads", process.env.S3_BUCKET, key);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, draw(colorHex));
    images.push(`${process.env.CDN_BASE_URL}/${key}`);
  }
  return images;
};

// As saved before sizes and lines existed: such products are still live.
const slug = "vision-long-book-colours";
if (await Product.exists({ slug })) {
  console.log("Demo book in colours: already there.");
} else {
  const variants = [];
  for (const [name, colorHex, stock, salePrice] of [["Red", "#D42B3C", 12, 85], ["Blue", "#2B5CD4", 3, 85], ["Green", "#117A47", 0, 95]]) {
    const images = await photos("demo-book", name, colorHex);
    variants.push({ type: "color", name, colorHex, stock, salePrice, sku: `VLB-${name.toUpperCase()}`, images });
  }
  await Product.create({
    slug, name: "Vision Long Book", brand: "Vision", categoryId: category._id, mrp: 110, salePrice: 85, sku: "VLB",
    description: "A long book in three colours. 200 ruled pages.", weightKg: 0.4, isNew: true, newArrival: true,
    images: variants[0].images, thumbnail: variants[0].images[0], variants, salesCount: 50,
  });
  console.log("Demo book in colours: added (red, blue, green sold out).");
}

// ── A register to choose size, lines and colour of ──────────────────────────
const register = "vision-register-sizes";
if (await Product.exists({ slug: register })) {
  console.log("Demo register in sizes: already there.");
} else {
  const group = (key, label, ...values) => ({ key, label, values: values.map((value) => ({ value })) });
  const red = { value: "Red", hex: "#D42B3C", images: await photos("demo-register", "Red", "#D42B3C") };
  const blue = { value: "Blue", hex: "#2B5CD4", images: await photos("demo-register", "Blue", "#2B5CD4") };
  // A5 double line is not made in blue.
  const variants = [
    ["A4", "Single line", "Red", 20], ["A4", "Single line", "Blue", 8], ["A4", "Double line", "Red", 12],
    ["A4", "Double line", "Blue", 0], ["A5", "Single line", "Red", 15], ["A5", "Single line", "Blue", 3],
    ["A5", "Double line", "Red", 4],
  ].map(([size, lines, color, stock]) => ({
    type: "option", name: `${size} · ${lines} · 200 pages · ${color}`, attributes: { size, lines, pages: "200 pages", color }, stock,
    ...(size === "A4" ? { mrp: 180, salePrice: 135 } : { mrp: 110, salePrice: 85 }),
  }));
  await Product.create({
    slug: register, name: "Vision Register", brand: "Vision", kind: "book", categoryId: category._id, mrp: 110, salePrice: 85,
    description: "A hard-cover register in two sizes.", weightKg: 0.5, isNew: true, newArrival: true,
    optionGroups: [
      group("size", "Size", "A4", "A5"), group("lines", "Lines", "Single line", "Double line"),
      group("pages", "Pages", "200 pages"), { key: "color", label: "Colour", values: [red, blue] },
    ],
    images: red.images, thumbnail: red.images[0], variants, salesCount: 40,
  });
  console.log("Demo register in sizes: added (A4 and A5, single and double line, red and blue).");
}
await mongoose.disconnect();
