import mongoose from "mongoose";

const { Schema } = mongoose;

const appConfigSchema = new Schema(
  {
    key: { type: String, default: "default", unique: true },
    minSupportedVersion: { type: String, default: "1.0.0" },
    forceUpdate: { type: Boolean, default: false },
    maintenance: {
      active: { type: Boolean, default: false },
      message: { type: String, default: null },
    },
    featureFlags: { type: Schema.Types.Mixed, default: { guestCheckout: false, wishlistShare: true } },
    limits: {
      codLimit: { type: Number, default: 5000 },
      cartMaxItems: { type: Number, default: 50 },
      cartMaxQtyPerItem: { type: Number, default: 10 },
      minOrderValue: { type: Number, default: 0 },
      freeDeliveryAbove: { type: Number, default: 499 },
    },
    store: {
      name: { type: String, default: "Huseni Stationery & Paper Mart" },
      address: { type: String, default: "Pinjarwad M.G. Road, Godhra – 389001" },
      phone: { type: String, default: "+919876543210" },
      hours: { type: String, default: "Mon – Sat · 10 AM – 9 PM" },
      lat: { type: Number, default: 22.7757 },
      lng: { type: Number, default: 73.6196 },
      directionsUrl: { type: String, default: "https://maps.google.com/?q=22.7757,73.6196" },
    },
    policies: {
      tos: { type: String, default: "https://husenih.com/tos" },
      privacy: { type: String, default: "https://husenih.com/privacy" },
      refund: { type: String, default: "https://husenih.com/refund" },
    },
  },
  { timestamps: true, versionKey: false },
);

const AppConfig = mongoose.models.AppConfig || mongoose.model("AppConfig", appConfigSchema);
export default AppConfig;
