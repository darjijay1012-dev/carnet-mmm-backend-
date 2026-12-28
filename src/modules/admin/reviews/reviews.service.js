import Review from "../../review/review.model.js";
import Product from "../../product/product.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination, parseSort } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";

const STATUS_FROM_DB = {
  approved: "Approved",
  rejected: "Rejected",
  flagged: "Flagged",
  pending_moderation: "Pending",
  pending: "Pending",
};

const STATUS_TO_DB = {
  Approved: "approved",
  Rejected: "rejected",
  Flagged: "flagged",
  Pending: "pending_moderation",
};

const toAdminReview = (r, productById = new Map()) => {
  const p = productById.get(r.productId);
  return {
    id: r._id,
    productId: r.productId,
    productName: p?.name ?? r.productId,
    productImage: p?.thumbnail ?? p?.images?.[0] ?? null,
    customerName: r.userName,
    verifiedPurchase: r.verifiedPurchase,
    rating: r.rating,
    title: r.title ?? null,
    comment: r.text,
    date: r.createdAt,
    status: STATUS_FROM_DB[r.status] ?? "Pending",
    orderId: r.orderId,
    adminReply: r.adminReply?.text ? { text: r.adminReply.text, repliedAt: r.adminReply.repliedAt } : null,
  };
};

const hydrate = async (docs) => {
  const ids = [...new Set(docs.map((d) => d.productId))];
  const products = ids.length ? await Product.find({ _id: { $in: ids } }).lean() : [];
  const byId = new Map(products.map((p) => [p._id, p]));
  return docs.map((d) => toAdminReview(d, byId));
};

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const sort = parseSort(q.sort, { date: "createdAt", rating: "rating" }, { createdAt: -1 });
  const filter = { deletedAt: null };
  if (q.status && q.status !== "All") filter.status = STATUS_TO_DB[q.status];
  if (q.rating && q.rating !== "All") filter.rating = Number(q.rating);
  if (q.productId) filter.productId = q.productId;

  const [docs, total] = await Promise.all([
    Review.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Review.countDocuments(filter),
  ]);
  const data = await hydrate(docs);
  return { data, meta: buildMeta(page, limit, total) };
};

export const summary = async () => {
  const [agg, counts] = await Promise.all([
    Review.aggregate([
      { $match: { status: "approved", deletedAt: null } },
      { $group: { _id: null, avg: { $avg: "$rating" }, total: { $sum: 1 } } },
    ]),
    Review.aggregate([
      { $match: { deletedAt: null } },
      { $group: { _id: { s: "$status", r: "$rating" }, c: { $sum: 1 } } },
    ]),
  ]);

  const starBreakdown = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let pending = 0;
  let lowRating = 0;
  for (const r of counts) {
    if (r._id.r) starBreakdown[r._id.r] = (starBreakdown[r._id.r] ?? 0) + r.c;
    if (r._id.s === "pending_moderation" || r._id.s === "pending") pending += r.c;
    if (r._id.r && r._id.r <= 2) lowRating += r.c;
  }

  return {
    avgRating: Number(((agg[0]?.avg ?? 0)).toFixed(1)),
    totalReviews: agg[0]?.total ?? 0,
    pendingCount: pending,
    lowRatingCount: lowRating,
    starBreakdown,
  };
};

const setStatus = async (id, status, extra, req, action) => {
  const r = await Review.findById(id);
  if (!r) throw ApiError.notFound("NOT_FOUND", "Review not found");
  r.status = status;
  if (extra?.rejectReason !== undefined) r.rejectReason = extra.rejectReason;
  if (extra?.flagReason !== undefined) r.flagReason = extra.flagReason;
  await r.save();
  await writeAudit({ req, action, resource: "review", resourceId: id, after: { status, ...extra } });
  const [enriched] = await hydrate([r.toObject()]);
  return enriched;
};

export const approve = (id, req) => setStatus(id, "approved", null, req, "review.approve");

export const reject = (id, { reason }, req) =>
  setStatus(id, "rejected", { rejectReason: reason }, req, "review.reject");

export const flag = (id, { reason }, req) =>
  setStatus(id, "flagged", { flagReason: reason }, req, "review.flag");

export const remove = async (id, req) => {
  const r = await Review.findById(id);
  if (!r) throw ApiError.notFound("NOT_FOUND", "Review not found");
  r.deletedAt = new Date();
  await r.save();
  await writeAudit({ req, action: "review.delete", resource: "review", resourceId: id });
  return { deleted: true };
};

export const reply = async (id, { text }, req) => {
  const r = await Review.findById(id);
  if (!r) throw ApiError.notFound("NOT_FOUND", "Review not found");
  r.adminReply = { text, repliedBy: req?.admin?.id ?? null, repliedAt: new Date() };
  await r.save();
  await writeAudit({ req, action: "review.reply", resource: "review", resourceId: id });
  const [enriched] = await hydrate([r.toObject()]);
  return enriched;
};
