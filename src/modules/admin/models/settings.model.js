import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Single-document store for global store settings. Six logical sections
 * (general, payments, shipping, notifications, tax, advanced) live as nested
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
    addressLines: [
      "Pinjarwad, M.G. Road, Limdi Falia, Nichawas Bazar",
      "Godhra – 389001, Panchmahal, Gujarat, India",
    ],
    authorisedSignatory: "Murtuza Valikarimwala",
    storeEmail: "support@carnetstore.in",
    storePhone: "+91 98765 00000",
    storeAddress: "Godhra, Gujarat",
    currency: "INR",
    timezone: "Asia/Kolkata",
    maintenanceMode: false,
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
    razorpayEnabled: false,
    razorpayKeyId: "",
    walletEnabled: false,
  },
  shipping: {
    defaultZoneId: null,
    freeShippingThreshold: 499,
    shiprocketEnabled: false,
    shiprocketToken: "",
  },
  notifications: {
    orderConfirmationEmail: true,
    orderConfirmationSms: true,
    lowStockAlertEmail: true,
    fcmServerKey: "",
  },
  tax: {
    gstEnabled: true,
    gstNumber: "",
    defaultGstRate: 18,
  },
  advanced: {
    auditLogEnabled: true,
    apiRateLimit: 100,
  },
};

const Settings = mongoose.models.Settings || mongoose.model("Settings", settingsSchema);
export default Settings;
