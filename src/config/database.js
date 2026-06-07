import mongoose from "mongoose";
import env from "./env.js";
import logger from "./logger.js";

mongoose.set("strictQuery", true);
// NOTE: `sanitizeFilter` was disabled (2026-06-07). It wraps every raw operator
// object ({$in},{$ne},{$gt},…) in `$eq`, which threw CastErrors across ~20
// legitimate server-built filters (product/coupon/order/dashboard/analytics/
// customers/payments/cod/delivery/inventory/reviews/inbox/wishlist/…). The
// injection vector it guards is already closed: every route validates query/body
// with strict, scalar-typed zod schemas before any value reaches a query, and
// filters are assembled field-by-field from those validated scalars (never by
// spreading raw req objects). If re-enabled, audit those services and wrap each
// raw operator in `mongoose.trusted(...)` (see cart.service.js / product.service.js).
// mongoose.set("sanitizeFilter", true);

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
