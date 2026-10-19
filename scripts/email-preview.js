/**
 * Render every transactional email with sample data and screenshot it.
 *
 *   npm run email:preview
 *
 * Writes <name>.html and <name>.txt for each template to ./email-previews/,
 * plus desktop (680px) and mobile (375px) PNGs when a Chromium is available —
 * these are the two widths that actually catch layout breaks.
 *
 * Chromium comes from the admin workspace's Playwright install; if it is not
 * there the HTML and text still render and only the screenshots are skipped,
 * so this works in CI without a browser.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

// Point the logo at the local PNG so a preview verifies the real layout before
// the asset is deployed. Must be set before the templates module is imported,
// because it reads EMAIL_LOGO_URL at module load.
const LOCAL_LOGO = pathToFileURL(path.resolve("src/public/email-logo.png")).href;
process.env.EMAIL_LOGO_URL = process.env.EMAIL_LOGO_URL_OVERRIDE ?? LOCAL_LOGO;

const T = await import("../src/services/emailTemplates.js");

const OUT = path.resolve("email-previews");

const SAMPLE_ITEMS = [
  { name: "Classmate Spiral Notebook A5", qty: 2, price: 85 },
  { name: "Camel Student Watercolour 12 Shades", qty: 1, price: 149 },
  { name: "Reynolds 045 Carbure Pen — Pack of 10", qty: 1, price: 140 },
];

/** One entry per email the backend can send. */
const SAMPLES = {
  "otp-login": () => T.otpLogin({ code: "123456", ttlMinutes: 10 }),
  "otp-signup": () => T.otpSignup({ code: "408192", ttlMinutes: 10, name: "Demo One" }),
  "otp-password-reset": () => T.otpPasswordReset({ code: "771204", ttlMinutes: 10 }),
  "password-changed": () => T.passwordChanged({ name: "Demo One" }),
  welcome: () => T.welcome({ name: "Demo One" }),
  "order-confirmation": () =>
    T.orderConfirmation({
      name: "Demo One",
      orderNumber: "CN-481920",
      items: SAMPLE_ITEMS,
      subtotal: 459,
      delivery: 40,
      discount: 50,
      couponCode: "WELCOME50",
      gst: 68,
      gstRate: 18,
      total: 449,
      paymentMethod: "online",
      address: {
        name: "Demo One",
        line1: "Station Road",
        city: "Godhra",
        pincode: "389001",
      },
    }),
  "order-shipped": () =>
    T.orderShipped({
      name: "Demo One", orderNumber: "CN-481920", items: SAMPLE_ITEMS,
      subtotal: 459, delivery: 40, gst: 68, gstRate: 18, total: 499,
      trackingUrl: "https://shreemaruti.com/track/SM123456789",
    }),
  "order-out-for-delivery": () =>
    T.orderOutForDelivery({
      name: "Demo One", orderNumber: "CN-481920", items: SAMPLE_ITEMS,
      subtotal: 459, delivery: 40, gst: 68, gstRate: 18, total: 499,
      trackingUrl: "https://shreemaruti.com/track/SM123456789",
    }),
  "order-delivered": () =>
    T.orderDelivered({
      name: "Demo One", orderNumber: "CN-481920", items: SAMPLE_ITEMS,
      subtotal: 459, delivery: 40, gst: 68, gstRate: 18, total: 499,
    }),
  "order-cancelled": () =>
    T.orderCancelled({
      name: "Demo Two", orderNumber: "CN-481921", items: SAMPLE_ITEMS.slice(0, 1),
      subtotal: 170, delivery: 40, gst: 26, gstRate: 18, total: 210,
      reason: "Ordered by mistake", refundExpected: true,
    }),
  "refund-processed": () =>
    T.refundProcessed({
      name: "Demo Two", orderNumber: "CN-481921", amount: 210, method: null,
    }),
  "support-reply": () =>
    T.supportReply({
      name: "Demo Three",
      subject: "Where is my order?",
      message:
        "Thanks for writing in — your order left our Godhra counter this morning and is out for delivery today.\n\nYou'll get a push the moment it's on its way.",
      ticketId: "tk_01M5AB6W85F8V77YX1NJTWE5MP",
    }),
  "bulk-inquiry": () =>
    T.bulkInquiryAlert({
      name: "Shree Vidya School",
      institution: "Shree Vidya High School",
      quantity: "500+",
      requiredBy: "15 Nov 2026",
      phone: "+919601313952",
      email: "office@shreevidya.example",
      productsNeeded: "500 ruled notebooks (A4)\n200 geometry boxes\nAssorted chart paper",
    }),
  "daily-digest": () =>
    T.dailySalesDigest({
      date: "19 October 2026",
      orders: 12,
      revenue: 8450,
      pending: 3,
      topProducts: [
        { name: "Classmate Spiral Notebook A5", units: 7 },
        { name: "Reynolds 045 Carbure Pen", units: 4 },
      ],
    }),
  "low-stock": () =>
    T.lowStockAlert({
      products: [
        { name: "Camel Student Watercolour 12 Shades", stock: 3 },
        { name: "Apsara Platinum Pencils", stock: 1 },
      ],
    }),
  "admin-invite": () =>
    T.adminInvite({
      name: "Murtuza",
      invitedBy: "Admin",
      role: "Manager",
      link: "https://carnet-mmm-admin.vercel.app/invite/sample-token",
      hours: 48,
    }),
  "admin-password-reset": () =>
    T.adminPasswordReset({
      name: "Murtuza",
      link: "https://carnet-mmm-admin.vercel.app/reset/sample-token",
      minutes: 30,
    }),
};

/** Playwright lives in the admin workspace; absent is fine. */
const loadChromium = async () => {
  const candidate = path.resolve(
    "..",
    "carnet_mmm_admin",
    "node_modules",
    "playwright-core",
    "index.js",
  );
  try {
    const mod = await import(pathToFileURL(candidate).href);
    return mod.chromium ?? mod.default?.chromium ?? null;
  } catch {
    return null;
  }
};

const run = async () => {
  mkdirSync(OUT, { recursive: true });
  const names = Object.keys(SAMPLES);
  console.log(`\nRendering ${names.length} templates → ${OUT}\n${"─".repeat(60)}`);

  const rendered = [];
  for (const name of names) {
    const mail = SAMPLES[name]();
    const htmlPath = path.join(OUT, `${name}.html`);
    writeFileSync(htmlPath, mail.html);
    writeFileSync(path.join(OUT, `${name}.txt`), `Subject: ${mail.subject}\n\n${mail.text}`);
    rendered.push({ name, htmlPath, subject: mail.subject });
    console.log(`  ${name.padEnd(24)} ${mail.subject}`);
  }

  const chromium = await loadChromium();
  if (!chromium) {
    console.log(
      `\n  Chromium not available — HTML and text written, screenshots skipped.\n`,
    );
    return;
  }

  const browser = await chromium.launch();
  const widths = [
    ["desktop", 680],
    ["mobile", 375],
  ];
  let shots = 0;
  const problems = [];

  for (const [label, width] of widths) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    for (const r of rendered) {
      await page.goto(pathToFileURL(r.htmlPath).href, {
        waitUntil: "domcontentloaded",
        timeout: 20000,
      });
      // The logo is the one remote asset. Wait for it briefly rather than for
      // network idle: the host may be cold-starting, and a slow logo should
      // not stall the whole preview run.
      const logoOk = await page
        .waitForFunction(
          () => {
            const img = document.querySelector("img");
            return img ? img.complete && img.naturalWidth > 0 : true;
          },
          null,
          { timeout: 15000 },
        )
        .then(() => true)
        .catch(() => false);
      const overflow = await page.evaluate(
        () => document.documentElement.scrollWidth > document.documentElement.clientWidth,
      );
      if (!logoOk) problems.push(`${r.name} (${label}): logo did not load`);
      if (overflow) problems.push(`${r.name} (${label}): horizontal overflow`);
      await page.screenshot({
        path: path.join(OUT, `${r.name}.${label}.png`),
        fullPage: true,
      });
      shots += 1;
    }
    await page.close();
  }
  await browser.close();

  console.log(`\n  ${shots} screenshots written.`);
  if (problems.length) {
    console.log(`\n  Problems:`);
    for (const p of problems) console.log(`    - ${p}`);
    process.exitCode = 1;
  } else {
    console.log(`  Logo loaded and no horizontal overflow at 680px or 375px.\n`);
  }
};

run().catch((err) => {
  console.error("\nemail:preview failed:", err.message);
  process.exit(1);
});
