import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * Image links from product CSV imports that were already downloaded and
 * stored on our image storage: link → stored URL. Re-importing the same sheet
 * (to update prices or stock) then reuses the stored copy instead of
 * downloading every picture again and filling the bucket with duplicates.
 */
const importedImageSchema = new Schema(
  {
    _id: { type: String }, // the normalised source link
    url: { type: String, required: true },
    mime: { type: String, default: null },
    bytes: { type: Number, default: null },
  },
  { timestamps: true, versionKey: false },
);

const ImportedImage = mongoose.models.ImportedImage || mongoose.model("ImportedImage", importedImageSchema);
export default ImportedImage;
