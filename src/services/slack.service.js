import env from "../config/env.js";
import logger from "../config/logger.js";

export const notifySlack = async (text, blocks) => {
  if (!env.SLACK_WEBHOOK_URL) return;
  try {
    await fetch(env.SLACK_WEBHOOK_URL, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text, blocks }),
      signal: AbortSignal.timeout(3000),
    });
  } catch (err) {
    logger.warn({ err }, "Slack webhook failed");
  }
};
