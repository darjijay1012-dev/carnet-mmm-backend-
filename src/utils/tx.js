import mongoose from "mongoose";

/**
 * Run `work(session)` inside a MongoDB transaction. If the server does not
 * support transactions (a standalone `mongod`, common in local dev), fall back
 * to running `work(null)` without a session — best-effort, non-atomic.
 *
 * Production runs against a replica set, so the transactional path is always
 * taken there; the fallback only triggers on standalone dev instances.
 *
 * `work` must thread the received session through every query/write
 * (`.session(session)`, `{ session }`). Passing `null`/`undefined` is a no-op,
 * so the same closure works in both modes.
 */
export async function withOptionalTransaction(work) {
  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await work(session);
    });
    return result;
  } catch (err) {
    if (isTransactionUnsupported(err)) {
      // Standalone Mongo: the first write is rejected before anything commits,
      // so re-running without a session cannot double-apply.
      return work(null);
    }
    throw err;
  } finally {
    session.endSession();
  }
}

function isTransactionUnsupported(err) {
  const msg = err?.message ?? "";
  return (
    err?.codeName === "IllegalOperation" ||
    err?.code === 20 ||
    /Transaction numbers are only allowed on a replica set member or mongos/i.test(msg) ||
    /Transactions are not supported/i.test(msg)
  );
}
