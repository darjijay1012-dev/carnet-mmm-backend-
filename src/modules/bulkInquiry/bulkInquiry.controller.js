import asyncHandler from "../../utils/asyncHandler.js";
import { ok, created } from "../../utils/ApiResponse.js";
import BulkInquiry from "./bulkInquiry.model.js";
import { notifySlack } from "../../services/slack.service.js";
import { sendMail } from "../../services/mail.service.js";

export const submit = asyncHandler(async (req, res) => {
  const doc = await BulkInquiry.create({
    ...req.body,
    userId: req.user?.id ?? null,
  });

  // Notify ops — failures don't block the user response.
  notifySlack(
    `New bulk inquiry from ${doc.name}`,
    [
      { type: "section", text: { type: "mrkdwn", text: `*${doc.name}* (${doc.institution ?? "—"})` } },
      { type: "section", text: { type: "mrkdwn", text: doc.productsNeeded } },
      { type: "context", elements: [{ type: "mrkdwn", text: `Phone: ${doc.phone}` }] },
    ],
  );
  sendMail({
    to: "bulk@husenih.com",
    subject: `Bulk inquiry — ${doc.name}`,
    text: `Name: ${doc.name}\nInstitution: ${doc.institution ?? "—"}\nQuantity: ${doc.quantity ?? "—"}\nNeeded by: ${doc.requiredBy ?? "—"}\nPhone: ${doc.phone}\n\nDetails:\n${doc.productsNeeded}`,
  });

  return created(res, { id: doc._id, status: doc.status });
});

export const myInquiries = asyncHandler(async (req, res) => {
  const docs = await BulkInquiry.find({ userId: req.user.id }).sort({ createdAt: -1 }).lean();
  return ok(res, {
    data: docs.map((d) => ({
      id: d._id,
      productsNeeded: d.productsNeeded,
      quantity: d.quantity,
      status: d.status,
      requiredBy: d.requiredBy,
      createdAt: d.createdAt,
    })),
  });
});
