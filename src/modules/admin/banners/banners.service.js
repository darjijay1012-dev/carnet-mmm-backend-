import Banner from "../models/banner.model.js";
import ApiError from "../../../utils/ApiError.js";
import { writeAudit } from "../models/auditLog.model.js";

const toAdmin = (b) => ({
  id: b._id,
  title: b.title,
  imageUrl: b.imageUrl,
  position: b.position,
  startDate: b.startDate,
  endDate: b.endDate,
  active: b.active,
  sortOrder: b.sortOrder,
  deepLink: b.deepLink,
});

export const list = async (q) => {
  const filter = { deletedAt: null };
  if (q.position && q.position !== "All") filter.position = q.position;
  if (q.active !== undefined) filter.active = q.active;
  const docs = await Banner.find(filter).sort({ sortOrder: 1, createdAt: -1 }).lean();
  return docs.map(toAdmin);
};

export const create = async (body, req) => {
  const doc = await Banner.create({
    ...body,
    startDate: new Date(body.startDate),
    endDate: new Date(body.endDate),
  });
  await writeAudit({ req, action: "banner.create", resource: "banner", resourceId: doc._id, after: body });
  return toAdmin(doc.toObject());
};

export const update = async (id, body, req) => {
  const doc = await Banner.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Banner not found");
  if (body.title !== undefined) doc.title = body.title;
  if (body.imageUrl !== undefined) doc.imageUrl = body.imageUrl;
  if (body.position !== undefined) doc.position = body.position;
  if (body.startDate !== undefined) doc.startDate = new Date(body.startDate);
  if (body.endDate !== undefined) doc.endDate = new Date(body.endDate);
  if (body.active !== undefined) doc.active = body.active;
  if (body.sortOrder !== undefined) doc.sortOrder = body.sortOrder;
  if (body.deepLink !== undefined) doc.deepLink = body.deepLink;
  await doc.save();
  await writeAudit({ req, action: "banner.update", resource: "banner", resourceId: id, after: body });
  return toAdmin(doc.toObject());
};

export const remove = async (id, req) => {
  const doc = await Banner.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Banner not found");
  doc.deletedAt = new Date();
  await doc.save();
  await writeAudit({ req, action: "banner.delete", resource: "banner", resourceId: id });
  return { deleted: true };
};

export const toggle = async (id, { active }, req) => {
  const doc = await Banner.findOne({ _id: id, deletedAt: null });
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Banner not found");
  doc.active = active;
  await doc.save();
  await writeAudit({ req, action: "banner.toggle", resource: "banner", resourceId: id, after: { active } });
  return toAdmin(doc.toObject());
};

export const reorder = async ({ order }, req) => {
  await Promise.all(order.map((id, i) => Banner.updateOne({ _id: id }, { $set: { sortOrder: i } })));
  await writeAudit({ req, action: "banner.reorder", resource: "banner", meta: { order } });
  return list({});
};
