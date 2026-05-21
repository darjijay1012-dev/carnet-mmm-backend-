import mongoose from "mongoose";
import env from "./env.js";
import logger from "./logger.js";

mongoose.set("strictQuery", true);
mongoose.set("sanitizeFilter", true);

export async function connectDatabase() {
  try {
    await mongoose.connect(env.MONGO_URI, {
      autoIndex: env.NODE_ENV !== "production",
      serverSelectionTimeoutMS: 10_000,
      maxPoolSize: 50,
    });
    logger.info({ host: mongoose.connection.host, db: mongoose.connection.name }, "MongoDB connected");
  } catch (err) {
    logger.error({ err }, "MongoDB connection failed");
    throw err;
  }

  mongoose.connection.on("disconnected", () => logger.warn("MongoDB disconnected"));
  mongoose.connection.on("reconnected", () => logger.info("MongoDB reconnected"));
  mongoose.connection.on("error", (err) => logger.error({ err }, "MongoDB error"));
}

export async function disconnectDatabase() {
  await mongoose.disconnect();
  logger.info("MongoDB connection closed");
}
