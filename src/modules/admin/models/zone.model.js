import mongoose from "mongoose";
import { ulid } from "ulid";

const { Schema } = mongoose;

const newZoneId = () => `zn_${ulid()}`;

const zoneSchema = new Schema(
  {
    _id: { type: String, default: newZoneId },
    letter: { type: String, required: true, uppercase: true, trim: true, maxlength: 4 },
    name: { type: String, required: true, trim: true },
    coverage: { type: String, default: "" },
    pincodes: { type: [String], default: [], index: true },
    deliveryDays: { type: String, default: "1-2 days" },
    charge: { type: Number, default: 0, min: 0 },
    freeAbove: { type: Schema.Types.Mixed, default: null },
    color: { type: String, default: "#1C2951" },
    active: { type: Boolean, default: true, index: true },
    sortOrder: { type: Number, default: 0 },
  },
  {
    timestamps: true,
    versionKey: false,
    toJSON: {
      transform(_doc, ret) {
        ret.id = ret._id;
        delete ret._id;
        return ret;
      },
    },
  },
);

const Zone = mongoose.models.Zone || mongoose.model("Zone", zoneSchema);
export default Zone;
