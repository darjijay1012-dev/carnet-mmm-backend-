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
    storeName: "Huseni Stationery & Paper Mart",
    storeEmail: "support@husenistore.in",
    storePhone: "+91 98765 00000",
    storeAddress: "Godhra, Gujarat",
    currency: "INR",
    timezone: "Asia/Kolkata",
    maintenanceMode: false,
  },
  payments: {
    razorpayEnabled: false,
    razorpayKeyId: "",
    codEnabled: true,
    codMinOrder: 0,
    codMaxOrder: 5000,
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
