import Zone from "../models/zone.model.js";
import ApiError from "../../../utils/ApiError.js";
import { writeAudit } from "../models/auditLog.model.js";

const toZone = (z) => ({
  id: z._id,
  letter: z.letter,
  name: z.name,
  coverage: z.coverage,
  pincodes: z.pincodes,
  deliveryDays: z.deliveryDays,
  charge: z.charge,
  freeAbove: z.freeAbove,
  active: z.active,
  color: z.color,
  sortOrder: z.sortOrder,
});

export const list = async () => {
  const docs = await Zone.find().sort({ sortOrder: 1, letter: 1 }).lean();
  return docs.map(toZone);
};

const dedupe = (pincodes) => [...new Set(pincodes ?? [])];

/** One zone per letter, so the app and the zone list never disagree. */
const assertLetterFree = async (letter, exceptId = null) => {
  if (!letter) return;
  const clash = await Zone.findOne({ letter: letter.toUpperCase(), ...(exceptId ? { _id: { $ne: exceptId } } : {}) }).lean();
  if (clash) {
    throw ApiError.conflict("DUPLICATE", `Zone ${letter.toUpperCase()} already exists ("${clash.name}")`, {
      field: "letter",
    });
  }
};

export const create = async (body, req) => {
  await assertLetterFree(body.letter);
  if (body.pincodes) body.pincodes = dedupe(body.pincodes);
  const doc = await Zone.create(body);
  await writeAudit({ req, action: "zone.create", resource: "zone", resourceId: doc._id, after: body });
  return toZone(doc.toObject());
};

export const update = async (id, body, req) => {
  const doc = await Zone.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Zone not found");
  // Only when the letter changes, so zones saved before this check still save.
  if (body.letter && body.letter.toUpperCase() !== doc.letter) await assertLetterFree(body.letter, id);
  if (body.pincodes) body.pincodes = dedupe(body.pincodes);
  Object.assign(doc, body);
  await doc.save();
  await writeAudit({ req, action: "zone.update", resource: "zone", resourceId: id, after: body });
  return toZone(doc.toObject());
};

export const remove = async (id, req) => {
  const doc = await Zone.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Zone not found");
  await doc.deleteOne();
  await writeAudit({ req, action: "zone.delete", resource: "zone", resourceId: id });
  return { deleted: true };
};

export const lookup = async ({ pincode }) => {
  const zone = await Zone.findOne({ pincodes: pincode, active: true }).lean();
  if (!zone) return { serviceable: false };
  return {
    serviceable: true,
    zone: { id: zone._id, letter: zone.letter, name: zone.name, coverage: zone.coverage },
    charge: zone.charge,
    deliveryDays: zone.deliveryDays,
    freeAbove: zone.freeAbove,
  };
};

export const importPincodes = async (csvText, req) => {
  // CSV format: pincode,zoneLetter
  const lines = csvText.split(/\r?\n/).filter(Boolean);
  if (lines.length < 2) return { imported: 0, failed: 0, errors: [] };
  const headers = lines[0].split(",").map((s) => s.trim());
  const pIdx = headers.indexOf("pincode");
  const lIdx = headers.indexOf("zoneLetter");
  if (pIdx < 0 || lIdx < 0) return { imported: 0, failed: 0, errors: [{ message: "headers must include pincode,zoneLetter" }] };

  const byLetter = new Map();
  for (let i = 1; i < lines.length; i += 1) {
    const cols = lines[i].split(",");
    const pc = cols[pIdx]?.trim();
    const letter = cols[lIdx]?.trim().toUpperCase();
    if (!/^\d{6}$/.test(pc ?? "") || !letter) continue;
    if (!byLetter.has(letter)) byLetter.set(letter, []);
    byLetter.get(letter).push(pc);
  }

  let imported = 0;
  const errors = [];
  for (const [letter, pcs] of byLetter.entries()) {
    // eslint-disable-next-line no-await-in-loop
    const z = await Zone.findOne({ letter });
    if (!z) {
      errors.push({ field: "zoneLetter", message: `No zone with letter ${letter}` });
      continue;
    }
    const merged = [...new Set([...(z.pincodes ?? []), ...pcs])];
    z.pincodes = merged;
    // eslint-disable-next-line no-await-in-loop
    await z.save();
    imported += pcs.length;
  }
  await writeAudit({ req, action: "zone.import_pincodes", resource: "zone", meta: { imported } });
  return { imported, failed: errors.length, errors };
};
