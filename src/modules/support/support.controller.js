import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created } from "../../utils/ApiResponse.js";
import ApiError from "../../utils/ApiError.js";
import SupportTicket, { SupportMessage } from "./support.model.js";

const ticketSummary = (t) => ({
  id: t._id,
  subject: t.subject,
  category: t.category,
  orderId: t.orderId,
  status: t.status,
  lastMessageAt: t.lastMessageAt,
  // The app shows an unread dot when support has answered since the customer
  // last opened the thread, so it needs to know when we last replied.
  lastAgentReplyAt: t.lastAgentReplyAt ?? null,
  createdAt: t.createdAt,
});

export const createTicket = asyncHandler(async (req, res) => {
  const ticket = await SupportTicket.create({
    userId: req.user.id,
    subject: req.body.subject,
    category: req.body.category,
    orderId: req.body.orderId ?? null,
  });
  await SupportMessage.create({
    ticketId: ticket._id,
    senderId: req.user.id,
    senderRole: "user",
    message: req.body.message,
    attachments: req.body.attachments ?? [],
  });
  // A new ticket is one thread waiting on us; drives the admin Inbox badge.
  await SupportTicket.updateOne({ _id: ticket._id }, { $set: { adminUnreadCount: 1 } });
  return created(res, ticketSummary(ticket));
});

export const listTickets = asyncHandler(async (req, res) => {
  const docs = await SupportTicket.find({ userId: req.user.id }).sort({ createdAt: -1 }).lean();
  return ok(res, { data: docs.map(ticketSummary) });
});

export const getTicket = asyncHandler(async (req, res) => {
  const ticket = await SupportTicket.findOne({ _id: req.params.id, userId: req.user.id }).lean();
  if (!ticket) throw ApiError.notFound("TICKET_NOT_FOUND");
  const messages = await SupportMessage.find({ ticketId: ticket._id }).sort({ createdAt: 1 }).lean();
  return ok(res, {
    ...ticketSummary(ticket),
    thread: messages.map((m) => ({
      id: m._id,
      senderRole: m.senderRole,
      message: m.message,
      attachments: m.attachments,
      createdAt: m.createdAt,
    })),
  });
});

export const reply = asyncHandler(async (req, res) => {
  const ticket = await SupportTicket.findOne({ _id: req.params.id, userId: req.user.id });
  if (!ticket) throw ApiError.notFound("TICKET_NOT_FOUND");
  const msg = await SupportMessage.create({
    ticketId: ticket._id,
    senderId: req.user.id,
    senderRole: "user",
    message: req.body.message,
    attachments: req.body.attachments ?? [],
  });
  ticket.lastMessageAt = msg.createdAt;
  ticket.adminUnreadCount = (ticket.adminUnreadCount ?? 0) + 1;
  if (ticket.status === "resolved" || ticket.status === "closed") ticket.status = "open";
  await ticket.save();
  return created(res, {
    id: msg._id,
    message: msg.message,
    attachments: msg.attachments,
    createdAt: msg.createdAt,
  });
});

// Contact details for the app's Help & Support screen. Keep in step with the
// app's lib/core/config/support_contact.dart and carnet_mmm_site/site.config.ts
// — a support number a customer cannot reach is a Play and Razorpay review risk.
export const channels = asyncHandler(async (_req, res) => {
  return ok(res, {
    whatsapp: "+919601313952",
    phone: "+919601313952",
    phoneHours: "10am – 9pm",
    email: "husenistationery87@gmail.com",
    responseSla: "Within 24h",
  });
});
