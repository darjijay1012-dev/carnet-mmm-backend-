import Conversation from "../models/conversation.model.js";
import QuickReply from "../models/quickReply.model.js";
import Product from "../../product/product.model.js";
import ApiError from "../../../utils/ApiError.js";
import { buildMeta, parsePagination } from "../admin.response.js";

const toListRow = (c) => ({
  id: c._id,
  customer: c.customer,
  customerPhone: c.customerPhone,
  avatarInitials: c.avatarInitials,
  lastMessage: c.lastMessage,
  lastTime: c.lastTime,
  unreadCount: c.unreadCount,
  status: c.status,
  messageCount: c.messages?.length ?? 0,
});

const toDetail = (c) => ({
  ...toListRow(c),
  messages: (c.messages ?? []).map((m) => ({
    id: m._id,
    from: m.from,
    text: m.text,
    timestamp: m.timestamp,
    attachments: m.attachments ?? [],
  })),
  quotes: c.quotes ?? [],
});

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const filter = {};
  if (q.tab === "Open") filter.status = "Open";
  else if (q.tab === "Bulk") filter.status = "Bulk Inquiry";
  else if (q.tab === "Resolved") filter.status = "Resolved";
  if (q.search) {
    const r = new RegExp(q.search.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    filter.$or = [{ customer: r }, { customerPhone: r }, { lastMessage: r }];
  }
  const [docs, total] = await Promise.all([
    Conversation.find(filter, { messages: 0 }).sort({ lastTime: -1 }).skip(skip).limit(limit).lean(),
    Conversation.countDocuments(filter),
  ]);
  return { data: docs.map(toListRow), meta: buildMeta(page, limit, total) };
};

export const getById = async (id) => {
  const doc = await Conversation.findById(id).lean();
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Conversation not found");
  return toDetail(doc);
};

export const sendMessage = async (id, body, req) => {
  const doc = await Conversation.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Conversation not found");
  const msg = {
    from: "admin",
    senderId: req?.admin?.id ?? null,
    text: body.text,
    attachments: body.attachments ?? [],
    timestamp: new Date(),
  };
  doc.messages.push(msg);
  doc.lastMessage = body.text;
  doc.lastTime = msg.timestamp;
  // Admin replying doesn't increment unread; it implicitly clears it.
  doc.unreadCount = 0;
  await doc.save();
  const stored = doc.messages[doc.messages.length - 1];
  return {
    id: stored._id,
    from: stored.from,
    text: stored.text,
    timestamp: stored.timestamp,
    attachments: stored.attachments,
  };
};

export const updateStatus = async (id, { status }) => {
  const doc = await Conversation.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Conversation not found");
  doc.status = status;
  await doc.save();
  return toListRow(doc.toObject());
};

export const markRead = async (id) => {
  const doc = await Conversation.findByIdAndUpdate(id, { $set: { unreadCount: 0 } }, { new: true }).lean();
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Conversation not found");
  return toListRow(doc);
};

export const unreadCount = async () => {
  const rows = await Conversation.aggregate([{ $group: { _id: null, v: { $sum: "$unreadCount" } } }]);
  return { unreadCount: rows[0]?.v ?? 0 };
};

export const createQuote = async (id, body, req) => {
  const doc = await Conversation.findById(id);
  if (!doc) throw ApiError.notFound("NOT_FOUND", "Conversation not found");

  const productIds = body.items.map((i) => i.productId);
  const products = await Product.find({ _id: { $in: productIds } }).lean();
  const byId = new Map(products.map((p) => [p._id, p]));

  let total = 0;
  const items = body.items.map((i) => {
    const p = byId.get(i.productId);
    const line = i.negotiatedPrice * i.qty;
    total += line;
    return {
      productId: i.productId,
      name: p?.name ?? i.productId,
      qty: i.qty,
      unitPrice: i.negotiatedPrice,
      lineTotal: line,
    };
  });

  const quote = {
    items,
    validUntil: body.validUntil ? new Date(body.validUntil) : null,
    notes: body.notes ?? "",
    total,
    createdBy: req?.admin?.id ?? null,
    createdAt: new Date(),
  };
  doc.quotes.push(quote);
  // Also drop a system message into the thread so the customer sees the quote.
  doc.messages.push({
    from: "admin",
    senderId: req?.admin?.id ?? null,
    text: `Quote prepared — ${items.length} items, total ₹${total.toLocaleString("en-IN")}.${
      body.notes ? `\n${body.notes}` : ""
    }`,
    timestamp: new Date(),
  });
  doc.lastMessage = "Bulk quote prepared";
  doc.lastTime = new Date();
  await doc.save();
  return quote;
};

export const listQuickReplies = async () => {
  const docs = await QuickReply.find().sort({ createdAt: -1 }).lean();
  return docs.map((d) => ({ id: d._id, label: d.label, text: d.text }));
};

export const createQuickReply = async (body, req) => {
  const doc = await QuickReply.create({ ...body, createdBy: req?.admin?.id ?? null });
  return { id: doc._id, label: doc.label, text: doc.text };
};
