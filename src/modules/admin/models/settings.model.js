import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Single-document store for global store settings. Seven logical sections
 * (general, payments, shipping, notifications, tax, advanced, app) live as nested
 * Mixed objects so partial PATCHes can deep-merge without schema churn.
 */
const settingsSchema = new Schema(
  {
    _id: { type: String, default: "GLOBAL" },
    general: { type: Schema.Types.Mixed, default: {} },
    payments: { type: Schema.Types.Mixed, default: {} },
    shipping: { type: Schema.Types.Mixed, default: {} },
    notifications: { type: Schema.Types.Mixed, default: {} },
    tax: { type: Schema.Types.Mixed, default: {} },
    advanced: { type: Schema.Types.Mixed, default: {} },
    app: { type: Schema.Types.Mixed, default: {} },
  },
  { timestamps: true, versionKey: false },
);

export const DEFAULT_SETTINGS = {
  general: {
    // Brand wordmark. Rendered two-tone at the top of the tax invoice.
    storeName: "Carnet MMM",
    // Registered legal entity — this is the name that must match the GSTIN
    // registration, and it is NOT the same as the brand. Do not collapse the two.
    legalName: "Huseni Stationery & Paper Mart",
    // Seller address for the invoice header, one array element per rendered line.
    // Kept separate from `storeAddress` (single-line, used elsewhere) so the
    // invoice can show the full registered address without a code deploy.
    // Principal place of business exactly as on the GST registration certificate
    // (Form GST REG-06, GSTIN below). A tax invoice must carry this address.
    addressLines: [
      "Near Old Post Office, 4/1167 Sawliwad",
      "Godhra – 389001, Panchmahals, Gujarat, India",
    ],
    authorisedSignatory: "Murtuza Valikarimwala",
    // Real mailbox — also on the website (carnet_mmm_site/site.config.ts) and
    // in the app (lib/core/config/support_contact.dart). Printed on invoices.
    storeEmail: "husenistationery87@gmail.com",
    // Printed on every tax invoice. Keep in step with the app's
    // lib/core/config/support_contact.dart and carnet_mmm_site/site.config.ts.
    storePhone: "+91 96013 13952",
    storeAddress: "Godhra, Gujarat",
    // Public website: printed at the foot of every invoice page, and where the
    // policy pages live. Update when a custom domain replaces the Vercel URL.
    website: "https://carnet-mmm-marketing.vercel.app",
    maintenanceMode: false,
    maintenanceMessage: "We're making a few improvements. Please check back shortly.",
  },
  payments: {
    // The master switch, and the only field the store owner sets directly.
    //   both         – customer picks COD or online
    //   prepaid_only – every order must be paid online; COD is hidden in the app
    //   cod_only     – online payment is hidden; all orders are cash on delivery
    //
    // `codEnabled` / `onlineEnabled` are DERIVED from this by
    // modules/admin/settings/paymentPolicy.js and are never stored. Keeping a
    // second stored boolean is what let the admin panel and the app disagree
    // about COD before this was consolidated.
    mode: "both",
    codMinOrder: 0,
    // 0 means "no ceiling". Any positive value caps the order total for COD.
    codMaxOrder: 5000,
    codDisabledMessage:
      "Cash on Delivery is not available right now. Please pay online to place your order.",
    onlineDisabledMessage:
      "Online payment is temporarily unavailable. Please choose Cash on Delivery.",
    codBlockedPincodes: [],
    // On by default: switching it off hides online payment at checkout. The
    // Razorpay credentials themselves live in the server environment.
    razorpayEnabled: true,
  },
  shipping: {
    // How the customer's delivery charge is priced (storeSettings.deliveryFor):
    //   weight – chargeable kg × the per-kg rate for the delivery state's zone
    //   flat   – `deliveryFee` on every order
    chargeMode: "weight",
    // Flat-mode fee.
    deliveryFee: 40,
    // Weight-mode rates, ₹ per chargeable kg. "In state" is tax.homeState.
    ratePerKgInState: 40,
    ratePerKgOutOfState: 60,
    // Cart weight is rounded UP to a multiple of this, the way couriers bill
    // (0.5 → 1.2 kg is charged as 1.5 kg). 0 charges the exact weight.
    weightSlabKg: 0.5,
    // Used for a product whose weight has not been entered yet.
    defaultProductWeightKg: 0.5,
    // Orders at or above this subtotal ship free. 0 = free delivery is off.
    freeShippingThreshold: 500,
    // Master switch for the Shiprocket integration.
    shiprocketEnabled: true,
    // Login used for the Shiprocket API. Falls back to SHIPROCKET_EMAIL /
    // SHIPROCKET_PASSWORD. The password is stored sealed (utils/secretBox.js)
    // and never returned by the API.
    shiprocketEmail: "",
    shiprocketPasswordSealed: "",
    // Name of a pickup address on the Shiprocket account ("" → env/"Primary").
    pickupLocation: "",
    // When a shipment is booked automatically:
    //   placed    – COD at placement, online once payment is captured
    //   confirmed – when the order is marked Confirmed in the admin panel
    //   off       – only from the order page's "Create shipment" button
    autoCreateOn: "confirmed",
    autoAssignAwb: true,
    autoSchedulePickup: false,
    autoSyncTracking: true,
    cancelOnShiprocket: true,
    // Parcel defaults sent with every shipment.
    parcelWeightKg: 0.5,
    parcelLengthCm: 10,
    parcelBreadthCm: 10,
    parcelHeightCm: 5,
  },
  notifications: {
    orderConfirmationEmail: true,
    lowStockAlertEmail: true,
  },
  tax: {
    gstEnabled: true,
    // Huseni Stationery & Paper Mart, registered 09/04/2019 (Form GST REG-06).
    gstNumber: "24AAHFH8907Q1ZR",
    defaultGstRate: 18,
    // State the store is registered in. A delivery address in this state is an
    // intra-state supply (CGST + SGST, in-state delivery rate); any other state
    // is inter-state (IGST, out-of-state delivery rate).
    homeState: "Gujarat",
  },
  advanced: {
    auditLogEnabled: true,
    // Requests per user (or IP) per minute across the API.
    apiRateLimit: 240,
  },
  // How the app looks. Changed on the admin's "App look" page, not in Settings.
  app: {
    // classic – the photo edge to edge; colour – the photo as a card on a
    // colour of its own (product.backdrop).
    productPage: "classic",
  },
};

const Settings = mongoose.models.Settings || mongoose.model("Settings", settingsSchema);
export default Settings;
