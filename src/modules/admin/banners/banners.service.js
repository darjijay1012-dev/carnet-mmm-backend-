import mongoose from "mongoose";
import { bannersFor, liveNow } from "../../coupon/homeTop.js";
import Banner, { HEADER_LOOK } from "../../coupon/offer.model.js";
import ApiError from "../../../utils/ApiError.js";
import { writeAudit } from "../models/auditLog.model.js";

/**
 * Banners live in one collection, written here and read by the storefront
 * (`appConfig/home.routes.js` and `coupon/offer.routes.js`). The stored names
 * are the storefront's — `isActive`, `deepLink`, `endsAt` — while the admin
 * panel speaks `active`, `ctaUrl`, `expiresAt`; the two mappers below are the
 * only place that translation happens.
 */
const toAdmin = (b) => ({
  id: b._id,
  title: b.title,
  subtitle: b.subtitle ?? null,
  tag: b.tag ?? null,
  imageUrl: b.imageUrl,
  ctaText: b.ctaText ?? null,
  ctaUrl: b.deepLink ?? null,
  placement: b.placement,
  theme: b.theme ?? null,
  layout: b.layout ?? "picture",
  look: b.layout === "header" ? { ...HEADER_LOOK, ...b.look } : null,
  active: b.isActive,
  isDefault: b.isDefault ?? false,
  sortOrder: b.sortOrder ?? 0,
  startsAt: b.startsAt ?? null,
  expiresAt: b.endsAt ?? null,
});

const parseDate = (value) => {
  if (value === null || value === undefined || value === "") return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) {
    throw ApiError.badRequest("VALIDATION_ERROR", "Date must be a valid date", { field: "startsAt/expiresAt" });
  }
  return d;
};

/** Admin field names → stored field names. Only keys present in `body` move. */
const toDoc = (body) => {
  const doc = {};
  for (const key of [
    "title",
    "subtitle",
    "tag",
    "imageUrl",
    "ctaText",
    "placement",
    "theme",
    "layout",
    "look",
    "sortOrder",
    "isDefault",
  ]) {
    if (body[key] !== undefined) doc[key] = body[key];
  }
  if (body.ctaUrl !== undefined) doc.deepLink = body.ctaUrl || null;
  if (body.active !== undefined) doc.isActive = body.active;
  if (body.startsAt !== undefined) doc.startsAt = parseDate(body.startsAt) ?? new Date();
  if (body.expiresAt !== undefined) doc.endsAt = parseDate(body.expiresAt);
  return doc;
};

export const list = async (q) => {
  const filter = { deletedAt: null };
  if (q.placement && q.placement !== "All") filter.placement = q.placement;
  if (q.active !== undefined) filter.isActive = q.active;
  const [docs, top] = await Promise.all([
    Banner.find(filter).sort({ sortOrder: 1, createdAt: -1 }).lean(),
    bannersFor("home_hero", new Date()),
  ]);
  const showing = new Set(top.map((b) => b._id));
  // `showing`: it is at the top of the app's home page at this moment.
  return docs.map((d) => ({ ...toAdmin(d), showing: showing.has(d._id) }));
};

/** Longest heading that still fits beside the picture, at any text size. */
const HEADER_TITLE_MAX = 40;

/** What a header needs that a picture does not. Checked on the whole banner, as an edit sends only part of it. */
const assertHeader = (b) => {
  if (b.layout !== "header") return;
  if (b.placement !== "home_hero") {
    throw ApiError.badRequest("VALIDATION_ERROR", "A colour header can only be at the top of the home page", { field: "placement" });
  }
  if (b.title.length > HEADER_TITLE_MAX) {
    throw ApiError.badRequest("VALIDATION_ERROR", `Keep the heading under ${HEADER_TITLE_MAX} letters, so it fits beside the picture`, { field: "title" });
  }
};

/** In front of every other banner of the slot. */
const frontOf = async (placement) => {
  const first = await Banner.findOne({ placement, deletedAt: null }).sort({ sortOrder: 1 }).select("sortOrder").lean();
  return (first?.sortOrder ?? 1) - 1;
};

export const create = async (body, req) => {
  const fields = toDoc(body);
  assertHeader(fields);
  fields.sortOrder ??= await frontOf(fields.placement);
  const doc = await Banner.create(fields);
  await writeAudit({ req, action: "banner.create", resource: "banner", resourceId: doc._id, after: body });
  return toAdmin(doc.toObject());
};

export const update = async (id, body, req) => {
  const doc = await Banner.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Banner not found");
  Object.assign(doc, toDoc(body));
  assertHeader(doc);
  await doc.save();
  await writeAudit({ req, action: "banner.update", resource: "banner", resourceId: id, after: body });
  return toAdmin(doc.toObject());
};

export const remove = async (id, req) => {
  const doc = await Banner.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Banner not found");
  doc.deletedAt = new Date();
  // A deleted banner must not keep showing on the storefront if the soft-delete
  // filter is ever missed somewhere.
  doc.isActive = false;
  await doc.save();
  await writeAudit({ req, action: "banner.delete", resource: "banner", resourceId: id });
  return { deleted: true };
};

export const toggle = async (id, { active }, req) => {
  const doc = await Banner.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Banner not found");
  doc.isActive = active;
  await doc.save();
  await writeAudit({ req, action: "banner.toggle", resource: "banner", resourceId: id, after: { active } });
  return toAdmin(doc.toObject());
};

/**
 * "Show this now": puts one banner at the top of the home page, given by id or
 * as "one of this layout": then one that could show already, else the latest
 * that was made. Switches on whatever keeps it from showing. `banner` is null
 * when the shop has none of that layout yet and has to make one first.
 *
 * A usual banner waits for campaigns to end, so to show it now the campaigns
 * have to be switched off: they are named in `switchedOff`.
 */
export const use = async ({ layout, id }, req) => {
  const now = new Date();
  const kind = {
    placement: "home_hero",
    deletedAt: null,
    ...(id ? { _id: id } : { layout: layout === "header" ? "header" : mongoose.trusted({ $ne: "header" }) }),
  };
  const newest = { sortOrder: 1, createdAt: -1 };
  const doc =
    (await Banner.findOne({ ...liveNow(now), ...kind, isDefault: mongoose.trusted({ $ne: true }) }).sort(newest)) ??
    (await Banner.findOne({ ...liveNow(now), ...kind }).sort(newest)) ??
    (await Banner.findOne(kind).sort({ createdAt: -1 }));
  if (!doc && id) throw ApiError.notFound("NOT_FOUND", "Banner not found");
  if (!doc) return { banner: null, switchedOff: [] };

  doc.isActive = true;
  if (doc.startsAt && doc.startsAt > now) doc.startsAt = now;
  if (doc.endsAt && doc.endsAt <= now) doc.endsAt = null;
  doc.sortOrder = await frontOf("home_hero");
  await doc.save();

  let switchedOff = [];
  if (doc.isDefault) {
    const running = { ...liveNow(now), placement: "home_hero", isDefault: mongoose.trusted({ $ne: true }) };
    switchedOff = (await Banner.find(running).select("title").lean()).map((b) => b.title);
    if (switchedOff.length) await Banner.updateMany(running, { $set: { isActive: false } });
  }
  await writeAudit({ req, action: "banner.use", resource: "banner", resourceId: doc._id, after: { switchedOff } });
  return { banner: toAdmin(doc.toObject()), switchedOff };
};

export const reorder = async ({ order }, req) => {
  await Promise.all(order.map((id, i) => Banner.updateOne({ _id: id }, { $set: { sortOrder: i } })));
  await writeAudit({ req, action: "banner.reorder", resource: "banner", meta: { order } });
  return list({});
};
