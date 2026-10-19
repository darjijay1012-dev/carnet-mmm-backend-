/**
 * Render sample invoices to ./tmp for visual comparison against
 * docs/invoice/Carnet_MMM_Invoice_Template.pdf.
 *
 *   node scripts/preview-invoice.js
 *
 * Fully in-memory. Opens no MongoDB connection, touches neither R2 bucket, and
 * reads no production environment — the orders, products and settings below are
 * literals. Safe to run anywhere.
 */
import fs from "node:fs/promises";
import path from "node:path";
import { generateInvoicePdf } from "../src/modules/order/invoice.service.js";

const OUT_DIR = path.join(process.cwd(), "tmp");

// Mirrors DEFAULT_SETTINGS from src/modules/admin/models/settings.model.js,
// inlined so this script never has to reach a database.
const settings = {
  general: {
    storeName: "Carnet MMM",
    legalName: "Huseni Stationery & Paper Mart",
    addressLines: [
      "Near Old Post Office, 4/1167 Sawliwad",
      "Godhra – 389001, Panchmahals, Gujarat, India",
    ],
    authorisedSignatory: "Murtuza Valikarimwala",
    storeEmail: "husenistationery87@gmail.com",
    storePhone: "+91 96013 13952",
    website: "https://carnet-mmm-marketing.vercel.app",
  },
  tax: { gstEnabled: true, gstNumber: "24AAHFH8907Q1ZR", defaultGstRate: 18 },
};

/** Gujarat + coupon + COD → CGST/SGST split, discount row shown. */
const gujaratOrder = {
  _id: "ORD-01JQ8F3K2M4N5P6Q7R8S9T",
  orderNumber: "CM250719001",
  status: "confirmed",
  placedAt: new Date("2026-07-17T10:24:00Z"),
  awb: "SR8842119006",
  couponCode: "WELCOME10",
  subtotal: 1876,
  delivery: 0,
  discount: 187.6,
  total: 1688.4,
  currency: "INR",
  address: {
    name: "Rehana Shaikh",
    phone: "+91 98250 41122",
    line1: "12, Anand Residency, Opp. Civil Hospital",
    line2: "Station Road",
    landmark: "Near Bus Depot",
    city: "Godhra",
    state: "Gujarat",
    pincode: "389001",
    country: "IN",
    gstin: null,
  },
  payment: { method: "cod", status: "paid", razorpayPaymentId: null, paidAt: new Date("2026-09-20T10:00:00Z") },
  invoice: { number: "CM/2026-27/000123", issuedAt: new Date("2026-07-19T09:00:00Z") },
  items: [
    {
      productId: "PRD-1",
      name: "Classmate Spiral Notebook, 300 Pages",
      brand: "Classmate",
      variantLabel: "Single Line · A4",
      sku: "CM-NB-300-A4",
      hsnCode: "4820",
      gstRate: 12,
      unitPrice: 285,
      mrp: 350,
      qty: 4,
      lineTotal: 1140,
    },
    {
      productId: "PRD-2",
      name: "Faber-Castell Ball Pen (Pack of 10)",
      brand: "Faber-Castell",
      variantLabel: null,
      sku: "FC-BP-10",
      hsnCode: "9608",
      gstRate: 18,
      unitPrice: 149,
      mrp: 180,
      qty: 2,
      lineTotal: 298,
    },
    {
      productId: "PRD-3",
      name: "Camlin Geometry Box",
      brand: "Camlin",
      variantLabel: null,
      sku: "CL-GEO-01",
      hsnCode: "9017",
      gstRate: 18,
      unitPrice: 299,
      mrp: 350,
      qty: 1,
      lineTotal: 299,
    },
    {
      // No snapshot values — exercises the productMap and hardcoded fallbacks.
      productId: "PRD-4",
      name: "A4 Copier Paper Ream, 75 GSM",
      brand: "JK Paper",
      variantLabel: null,
      sku: null,
      hsnCode: null,
      gstRate: null,
      unitPrice: 139,
      mrp: 180,
      qty: 1,
      lineTotal: 139,
    },
  ],
};

/** Maharashtra + online payment + no coupon → IGST, discount row suppressed. */
const maharashtraOrder = {
  _id: "ORD-01JQ9Z1Y2X3W4V5U6T7S8R",
  orderNumber: "CM250719002",
  status: "delivered",
  placedAt: new Date("2026-07-15T06:10:00Z"),
  awb: null,
  couponCode: null,
  subtotal: 2240,
  delivery: 40,
  discount: 0,
  total: 2280,
  currency: "INR",
  address: {
    name: "Ajinkya Deshmukh",
    phone: "+91 90210 77341",
    line1: "Flat 704, Sai Krupa Towers",
    line2: "Ghatkopar West",
    landmark: null,
    city: "Mumbai",
    state: "Maharashtra",
    pincode: "400086",
    country: "IN",
    gstin: "27AAECS1234K1ZP",
  },
  payment: {
    method: "online",
    status: "paid",
    razorpayPaymentId: "pay_QK2mN8vLpR4dXa",
    paidAt: new Date("2026-07-15T06:11:22Z"),
  },
  invoice: { number: "CM/2026-27/000124", issuedAt: new Date("2026-07-19T09:00:00Z") },
  items: [
    {
      productId: "PRD-5",
      name: "Nataraj Pencil Box (Pack of 100)",
      brand: "Nataraj",
      variantLabel: null,
      sku: "NR-PN-100",
      hsnCode: "9609",
      gstRate: 12,
      unitPrice: 560,
      mrp: 700,
      qty: 4,
      lineTotal: 2240,
    },
  ],
};

// Live products, consulted only where the order snapshot is null.
const productMap = {
  "PRD-4": { _id: "PRD-4", sku: "JK-A4-75", hsnCode: null, gstRate: null },
};

const cases = [
  { name: "sample-invoice.pdf", order: gujaratOrder, label: "Gujarat / COD / coupon → CGST+SGST" },
  {
    name: "sample-invoice-igst.pdf",
    order: maharashtraOrder,
    label: "Maharashtra / online / no coupon → IGST",
  },
];

const run = async () => {
  await fs.mkdir(OUT_DIR, { recursive: true });
  for (const c of cases) {
    const buf = await generateInvoicePdf(c.order, settings, productMap);
    const out = path.join(OUT_DIR, c.name);
    await fs.writeFile(out, buf);
    console.log(`✓ ${c.label}\n  → ${out}  (${buf.length.toLocaleString()} bytes)`);
  }
};

run().catch((err) => {
  console.error("Preview failed:", err);
  process.exit(1);
});
