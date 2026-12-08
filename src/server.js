import http from "node:http";
import app from "./app.js";
import env from "./config/env.js";
import logger from "./config/logger.js";
import { connectDatabase, disconnectDatabase } from "./config/database.js";
import { runIndexMigrations } from "./config/indexMigrations.js";
import { closeRedis, getRedis } from "./config/redis.js";
import { startScheduler, stopScheduler } from "./services/scheduler.service.js";
import { migrateReviewerAccount } from "./modules/testMode/testMode.service.js";
import { checkMailTransportAtBoot } from "./services/mail.service.js";

const server = http.createServer(app);
// Keep idle sockets open longer than the platform proxy does. If Node closes a
// kept-alive connection first, the proxy can reuse a socket that is already
// closing and the client gets a 502 — intermittent, and only under load.
server.keepAliveTimeout = 65_000;
server.headersTimeout = 66_000;

const shutdown = async (signal) => {
  logger.info({ signal }, "Shutdown signal received, closing connections...");
  // Railway sends SIGTERM on every deploy. Stop accepting, let in-flight
  // requests finish, and drop idle keep-alive sockets so close() isn't held
  // open by connections that will never send another request.
  server.close(async (err) => {
    if (err) logger.error({ err }, "Error closing HTTP server");
    try {
      stopScheduler();
      await disconnectDatabase();
      await closeRedis();
    } catch (e) {
      logger.error({ err: e }, "Error during shutdown");
    } finally {
      process.exit(err ? 1 : 0);
    }
  });
  server.closeIdleConnections?.();
  // hard exit after 15s
  setTimeout(() => {
    logger.error("Forcing process exit after 15s");
    process.exit(1);
  }, 15_000).unref();
};

process.on("SIGINT", () => shutdown("SIGINT"));
process.on("SIGTERM", () => shutdown("SIGTERM"));
process.on("unhandledRejection", (reason) => logger.error({ err: reason }, "Unhandled promise rejection"));
process.on("uncaughtException", (err) => {
  logger.fatal({ err }, "Uncaught exception");
  shutdown("uncaughtException");
});

(async () => {
  try {
    await connectDatabase();
    // Repairs indexes production never auto-builds (autoIndex is off there).
    await runIndexMigrations();
    // One-time move of the old REVIEWER_EMAIL / REVIEWER_OTP login into admin
    // Test Mode test accounts. Logged, not fatal: must not take the API down.
    await migrateReviewerAccount().catch((err) => logger.error({ err }, "Reviewer login migration failed"));
    getRedis(); // initialise (no-op if disabled)
    // Cron jobs (src/jobs/). Awaited because scheduling now reads each job's
    // enabled flag and schedule override from the database.
    await startScheduler();
    server.listen(env.PORT, () => {
      logger.info(`API listening on http://localhost:${env.PORT}${env.API_PREFIX}`);
      // After listen, never before: a slow SMTP probe must not delay boot.
      if (env.NODE_ENV !== "test") checkMailTransportAtBoot();
    });
  } catch (err) {
    logger.fatal({ err }, "Failed to boot server");
    process.exit(1);
  }
})();
