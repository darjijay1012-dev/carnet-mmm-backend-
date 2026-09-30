import Coupon, { CouponUsage } from "../../coupon/coupon.model.js";
import Order from "../../order/order.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination, parseSort } from "../admin.response.js";
import { writeAudit } from "../models/auditLog.model.js";
import { EXPIRED_COUPON_GRACE_DAYS } from "../../../jobs/coupon.jobs.js";

const DAY_MS = 24 * 60 * 60 * 1000;

const TYPE_FROM = { percent: "percentage", flat: "flat", freeship: "freeship" };
const TYPE_TO = { percentage: "percent", flat: "flat", freeship: "freeship" };

const statusOf = (c) => {
  const now = new Date();
  if (c.startsAt && new Date(c.startsAt) > now) return "scheduled";
  if (c.expiresAt && new Date(c.expiresAt) < now) return "expired";
  return c.isActive ? "active" : "inactive";
};

const toAdminCoupon = (c) => ({
  id: c._id,
  code: c.code,
  title: c.title,
  description: c.description,
  type: TYPE_FROM[c.type] ?? "percentage",
  value: c.value,
  minOrderValue: c.minOrder ?? 0,
  maxDiscount: c.maxDiscount ?? null,
  usageLimit: c.usageLimit ?? null,
  perUserLimit: c.perUserLimit ?? null,
  usedCount: c.usedCount ?? 0,
  startsAt: c.startsAt,
  expiresAt: c.expiresAt,
  active: c.isActive,
  status: statusOf(c),
  // When the cleanup job deletes an expired coupon (null while it is live).
  purgesAt:
    statusOf(c) === "expired" && c.expiresAt
      ? new Date(new Date(c.expiresAt).getTime() + EXPIRED_COUPON_GRACE_DAYS * DAY_MS)
      : null,
  applicableCategories: c.eligibleCategoryIds ?? [],
  applicableProducts: c.eligibleProductIds ?? [],
});

const tabFilter = (tab) => {
  const now = new Date();
  if (tab === "Active") return { isActive: true, expiresAt: { $gte: now } };
  if (tab === "Paused") return { isActive: false, expiresAt: { $gte: now } };
  if (tab === "Expired") return { expiresAt: { $lt: now } };
  return {};
};

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const sort = parseSort(q.sort, { code: "code", expiry: "expiresAt", usage: "usedCount" }, { createdAt: -1 });
  const filter = tabFilter(q.tab);
  const [docs, total] = await Promise.all([
    Coupon.find(filter).sort(sort).skip(skip).limit(limit).lean(),
    Coupon.countDocuments(filter),
  ]);
  return { data: docs.map(toAdminCoupon), meta: buildMeta(page, limit, total) };
};

export const counts = async () => {
  const now = new Date();
  const [all, active, paused, expired] = await Promise.all([
    Coupon.countDocuments({}),
    Coupon.countDocuments({ isActive: true, expiresAt: { $gte: now } }),
    Coupon.countDocuments({ isActive: false, expiresAt: { $gte: now } }),
    Coupon.countDocuments({ expiresAt: { $lt: now } }),
  ]);
  return { All: all, Active: active, Paused: paused, Expired: expired };
};

const buildDoc = (body) => ({
  code: body.code?.toUpperCase(),
  title: body.title ?? body.code,
  description: body.description ?? "",
  type: TYPE_TO[body.type] ?? body.type,
  value: body.value,
  minOrder: body.minOrderValue ?? 0,
  maxDiscount: body.maxDiscount ?? null,
  usageLimit: body.usageLimit ?? null,
  perUserLimit: body.perUserLimit ?? 1,
  startsAt: body.startsAt ? new Date(body.startsAt) : new Date(),
  expiresAt: new Date(body.expiresAt),
  isActive: body.active ?? true,
  eligibleCategoryIds: body.applicableCategories ?? [],
  eligibleProductIds: body.applicableProducts ?? [],
});

export const create = async (body, req) => {
  try {
    const doc = await Coupon.create(buildDoc(body));
    await writeAudit({ req, action: "coupon.create", resource: "coupon", resourceId: doc._id, after: body });
    return toAdminCoupon(doc.toObject());
  } catch (e) {
    if (e?.code === 11000) throw ApiError.conflict("CONFLICT", "Coupon code already exists");
    throw e;
  }
};

export const update = async (id, body, req) => {
  const doc = await Coupon.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Coupon not found");
  Object.assign(doc, buildDoc({ ...toAdminCoupon(doc.toObject()), ...body }));
  await doc.save();
  await writeAudit({ req, action: "coupon.update", resource: "coupon", resourceId: id, after: body });
  return toAdminCoupon(doc.toObject());
};

export const remove = async (id, req) => {
  const doc = await Coupon.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Coupon not found");
  await doc.deleteOne();
  await writeAudit({ req, action: "coupon.delete", resource: "coupon", resourceId: id });
  return { deleted: true };
};

export const toggle = async (id, { active }, req) => {
  const doc = await Coupon.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Coupon not found");
  doc.isActive = active;
  await doc.save();
  await writeAudit({ req, action: "coupon.toggle", resource: "coupon", resourceId: id, after: { active } });
  return toAdminCoupon(doc.toObject());
};

export const duplicate = async (id, req) => {
  const source = await Coupon.findById(id).lean();
  if (!source) throw ApiError.notFound("NOT_FOUND", "Coupon not found");
  const newCode = `${source.code}-COPY-${Date.now().toString(36).toUpperCase().slice(-4)}`;
  const dup = await Coupon.create({
    ...source,
    _id: undefined,
    code: newCode,
    usedCount: 0,
    createdAt: undefined,
    updatedAt: undefined,
  });
  await writeAudit({ req, action: "coupon.duplicate", resource: "coupon", resourceId: dup._id, meta: { sourceId: id } });
  return toAdminCoupon(dup.toObject());
};

export const analytics = async (id) => {
  const c = await Coupon.findById(id).lean();
  if (!c) throw ApiError.notFound("NOT_FOUND", "Coupon not found");
  const usages = await CouponUsage.find({ couponId: id }).lean();
  const orderIds = [...new Set(usages.map((u) => u.orderId).filter(Boolean))];
  const orders = orderIds.length ? await Order.find({ _id: { $in: orderIds } }).lean() : [];

  const revenue = orders.reduce((acc, o) => acc + (o.total ?? 0), 0);
  const aov = orders.length ? Math.round(revenue / orders.length) : 0;

  const productAgg = new Map();
  for (const o of orders) {
    for (const it of o.items ?? []) {
      const cur = productAgg.get(it.productId) ?? { id: it.productId, name: it.name, units: 0, revenue: 0 };
      cur.units += it.qty;
      cur.revenue += it.lineTotal;
      productAgg.set(it.productId, cur);
    }
  }
  const topProducts = [...productAgg.values()].sort((a, b) => b.revenue - a.revenue).slice(0, 5);

  return {
    usageCount: c.usedCount ?? 0,
    usageLimit: c.usageLimit ?? null,
    revenue,
    avgOrderValue: aov,
    topProducts,
  };
};

export const validateCode = async (code) => {
  if (!code) return { available: false };
  const found = await Coupon.findOne({ code: code.toUpperCase() }).lean();
  return { available: !found, code: code.toUpperCase() };
};
