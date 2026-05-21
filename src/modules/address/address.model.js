import mongoose from "mongoose";
import { newAddressId } from "../../utils/ids.js";

const { Schema } = mongoose;

const addressSchema = new Schema(
  {
    _id: { type: String, default: newAddressId },
    userId: { type: String, required: true, index: true },
    type: { type: String, enum: ["home", "work", "other"], default: "home" },
    name: { type: String, required: true, trim: true },
    phone: { type: String, required: true, trim: true },
    line1: { type: String, required: true, trim: true },
    line2: { type: String, default: null, trim: true },
    landmark: { type: String, default: null, trim: true },
    city: { type: String, required: true, trim: true },
    state: { type: String, required: true, trim: true },
    pincode: { type: String, required: true, trim: true, index: true },
    country: { type: String, default: "IN" },
    latitude: { type: Number, default: null },
    longitude: { type: Number, default: null },
    isDefault: { type: Boolean, default: false, index: true },
    isDeleted: { type: Boolean, default: false, index: true },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      virtuals: true,
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret._id;
        delete ret.userId;
        delete ret.isDeleted;
        return ret;
      },
    },
  },
);

addressSchema.index({ userId: 1, isDefault: 1 });

const Address = mongoose.models.Address || mongoose.model("Address", addressSchema);
export default Address;
