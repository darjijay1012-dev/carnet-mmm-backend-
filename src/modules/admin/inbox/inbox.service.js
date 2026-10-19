import SupportTicket, { SupportMessage } from "../../support/support.model.js";
import User from "../../user/user.model.js";
import QuickReply from "../models/quickReply.model.js";
import ApiError from "../../../utils/ApiError.js";
import logger from "../../../config/logger.js";
import { buildMeta, parsePagination } from "../admin.response.js";
import { enqueue } from "../../notification/notification.service.js";
import { sendMail } from "../../../services/mail.service.js";
import { supportReply } from "../../../services/emailTemplates.js";

/**
 * Admin Inbox, backed by the support tickets the app actually writes.
 *
 * This used to read a separate `Conversation` collection that nothing ever
 * populated, so every ticket a customer raised in the app was invisible here —
 * the Inbox always said "No conversations" while tickets piled up in
 * SupportTicket. Conversation has been removed; SupportTicket/SupportMessage
 * are the single source of truth.
 *
 * The response shape is the one the admin client already expected
 * (lib/api/inbox.ts), so the UI needed no changes.
 */

/** The admin speaks open/pending/resolved/closed; the model stores in_progress. */
export const STATUS_TO_DB = {
  open: "open",
  pending: "in_progress",
  resolved: "resolved",
  closed: "closed",
};
export const STATUS_FROM_DB = {
  open: "open",
  in_progress: "pending",
  resolved: "resolved",
  closed: "closed",
};

const escapeRegex = (v) => v.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const initialsOf = (name) =>
  (name ?? "")
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 2)
    .map((p) => p[0].toUpperCase())
    .join("");

/**
 * Is this ticket waiting on us?
 *
 * Derived rather than stored so tickets raised before `adminUnreadCount`
 * existed still count — a backfill would have meant writing to production for
 * something we can read from the data we already have. A thread is waiting if
 * it is still live and the customer has spoken more recently than we have.
 */
const awaitingReply = (t) => {
  if (t.status === "resolved" || t.status === "closed") return false;
  if ((t.adminUnreadCount ?? 0) > 0) return true;
  if (!t.lastAgentReplyAt) return true;
  return new Date(t.lastMessageAt) > new Date(t.lastAgentReplyAt);
};

export const toListRow = (t, user, lastMessage) => ({
  id: t._id,
  customerName: user?.name?.trim() || "Customer",
  customerPhone: user?.phone ?? "",
  customerEmail: user?.email ?? null,
  avatarInitials: initialsOf(user?.name) || "C",
  subject: t.subject,
  category: t.category,
  // The client shows `channel` beside the subject; the ticket category is the
  // closest thing we have and is more useful than a literal "app".
  channel: t.category,
  orderId: t.orderId ?? null,
  lastMessagePreview: (lastMessage?.message ?? "").slice(0, 140),
  lastMessageAt: t.lastMessageAt ?? t.createdAt,
  unreadCount: awaitingReply(t) ? Math.max(1, t.adminUnreadCount ?? 0) : 0,
  status: STATUS_FROM_DB[t.status] ?? "open",
  createdAt: t.createdAt,
});

export const toMessage = (m, ticketId, customerName) => ({
  id: m._id,
  conversationId: ticketId,
  author:
    m.senderRole === "agent" ? "admin" : m.senderRole === "system" ? "system" : "customer",
  authorName: m.senderRole === "agent" ? "Support" : customerName,
  body: m.message,
  attachments: m.attachments ?? [],
  createdAt: m.createdAt,
});

/** Hydrates tickets with their author and last message in two extra queries. */
const hydrate = async (tickets) => {
  if (!tickets.length) return [];
  const userIds = [...new Set(tickets.map((t) => t.userId))];
  const ticketIds = tickets.map((t) => t._id);

  const [users, lastMessages] = await Promise.all([
    User.find({ _id: { $in: userIds } })
      .select("name phone email")
      .lean(),
    SupportMessage.aggregate([
      { $match: { ticketId: { $in: ticketIds } } },
      { $sort: { createdAt: -1 } },
      { $group: { _id: "$ticketId", message: { $first: "$message" } } },
    ]),
  ]);

  const userById = new Map(users.map((u) => [u._id, u]));
  const msgByTicket = new Map(lastMessages.map((m) => [m._id, m]));
  return tickets.map((t) =>
    toListRow(t, userById.get(t.userId), msgByTicket.get(t._id)),
  );
};

export const list = async (q) => {
  const { page, limit, skip } = parsePagination(q);
  const filter = {};

  if (q.status && q.status !== "all") {
    const dbStatus = STATUS_TO_DB[q.status];
    if (dbStatus) filter.status = dbStatus;
  }
  if (q.category && q.category !== "all") filter.category = q.category;

  if (q.search) {
    const r = new RegExp(escapeRegex(q.search), "i");
    // Subject and order id live on the ticket; matching the message body as
    // well would need a second pass, so search those ids up front.
    const byMessage = await SupportMessage.find({ message: r })
      .distinct("ticketId")
      .catch(() => []);
    filter.$or = [{ subject: r }, { orderId: r }, { _id: { $in: byMessage } }];
  }

  const [docs, total] = await Promise.all([
    SupportTicket.find(filter).sort({ lastMessageAt: -1 }).skip(skip).limit(limit).lean(),
    SupportTicket.countDocuments(filter),
  ]);

  return { data: await hydrate(docs), meta: buildMeta(page, limit, total) };
};

export const getById = async (id) => {
  const ticket = await SupportTicket.findById(id).lean();
  if (!ticket) throw ApiError.notFound("NOT_FOUND", "Ticket not found");

  const [user, messages] = await Promise.all([
    User.findById(ticket.userId).select("name phone email").lean(),
    SupportMessage.find({ ticketId: id }).sort({ createdAt: 1 }).lean(),
  ]);

  // Opening a thread is the admin reading it.
  if (ticket.adminUnreadCount) {
    await SupportTicket.updateOne({ _id: id }, { $set: { adminUnreadCount: 0 } });
    ticket.adminUnreadCount = 0;
  }

  const row = toListRow(ticket, user, messages[messages.length - 1]);
  return { ...row, messages: messages.map((m) => toMessage(m, id, row.customerName)) };
};

/**
 * Agent reply. Stores the message, then tells the customer about it through
 * the in-app feed, a push, and an email — none of which may fail the reply.
 */
export const sendMessage = async (id, body, req) => {
  const ticket = await SupportTicket.findById(id);
  if (!ticket) throw ApiError.notFound("NOT_FOUND", "Ticket not found");

  const text = body.text ?? body.body;
  const msg = await SupportMessage.create({
    ticketId: id,
    senderId: req?.admin?.id ?? "admin",
    senderRole: "agent",
    message: text,
    attachments: (body.attachments ?? []).map((a) => (typeof a === "string" ? a : a.url)),
  });

  ticket.lastMessageAt = msg.createdAt;
  ticket.lastAgentReplyAt = msg.createdAt;
  ticket.adminUnreadCount = 0;
  // A reply on a resolved ticket reopens it; the customer is owed an answer.
  if (ticket.status === "resolved" || ticket.status === "closed") ticket.status = "in_progress";
  await ticket.save();

  notifyCustomerOfReply(ticket, text).catch((err) =>
    logger.error({ err, ticketId: id }, "Support reply notification failed"),
  );

  const user = await User.findById(ticket.userId).select("name").lean();
  return toMessage(msg.toObject(), id, user?.name ?? "Customer");
};

/** In-app + push + email. Best effort, each independent of the others. */
const notifyCustomerOfReply = async (ticket, text) => {
  const user = await User.findById(ticket.userId).select("name email").lean();

  await enqueue({
    userId: ticket.userId,
    type: "support_reply",
    title: "Support replied",
    body: text.length > 120 ? `${text.slice(0, 117)}…` : text,
    deepLink: `/support/tickets/${ticket._id}`,
    payload: { ticketId: ticket._id, subject: ticket.subject },
    iconKey: "support",
    tintKey: "primary",
  }).catch((err) =>
    logger.error({ err, ticketId: ticket._id }, "Support reply push failed"),
  );

  if (user?.email) {
    await sendMail({
      to: user.email,
      ...supportReply({
        name: user.name,
        subject: ticket.subject,
        message: text,
        ticketId: ticket._id,
      }),
    }).catch((err) =>
      logger.error({ err, ticketId: ticket._id }, "Support reply email failed"),
    );
  }
};

export const updateStatus = async (id, { status }) => {
  const dbStatus = STATUS_TO_DB[status];
  if (!dbStatus) throw ApiError.badRequest("INVALID_STATUS", "Unknown ticket status");

  const ticket = await SupportTicket.findByIdAndUpdate(
    id,
    { $set: { status: dbStatus } },
    { new: true },
  ).lean();
  if (!ticket) throw ApiError.notFound("NOT_FOUND", "Ticket not found");

  const user = await User.findById(ticket.userId).select("name phone email").lean();
  return toListRow(ticket, user, null);
};

export const markRead = async (id) => {
  const ticket = await SupportTicket.findByIdAndUpdate(
    id,
    { $set: { adminUnreadCount: 0 } },
    { new: true },
  ).lean();
  if (!ticket) throw ApiError.notFound("NOT_FOUND", "Ticket not found");
  const user = await User.findById(ticket.userId).select("name phone email").lean();
  return toListRow(ticket, user, null);
};

/**
 * Sidebar badge: how many tickets are waiting on us. Counts threads, not
 * messages — "3" should mean three customers need an answer.
 */
export const unreadCount = async () => {
  // Mirrors awaitingReply() in the database so the badge and the rows agree.
  const count = await SupportTicket.countDocuments({
    status: { $in: ["open", "in_progress"] },
    $or: [
      { adminUnreadCount: { $gt: 0 } },
      { lastAgentReplyAt: null },
      { $expr: { $gt: ["$lastMessageAt", "$lastAgentReplyAt"] } },
    ],
  });
  return { count, unreadCount: count };
};

export const listQuickReplies = async () => {
  const docs = await QuickReply.find().sort({ createdAt: -1 }).lean();
  return { data: docs.map((d) => ({ id: d._id, label: d.label, text: d.text })) };
};

export const createQuickReply = async (body) => {
  const doc = await QuickReply.create({ label: body.label, text: body.text });
  return { id: doc._id, label: doc.label, text: doc.text };
};
