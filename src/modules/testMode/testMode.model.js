import mongoose from "mongoose";

const { Schema } = mongoose;

/**
 * A customer account that signs in with a fixed, admin-set code instead of an
 * emailed one — for the Play Store reviewer and in-house QA, who cannot (or
 * should not have to) read a code from an inbox. Only a hash of the code is
 * stored; the admin panel can replace a code but never read it back.
 */
const testAccountSchema = new Schema(
  {
    email: { type: String, required: true, lowercase: true, trim: true },
    // argon2id hash of the 4–8 digit code. Never the plain code.
    codeHash: { type: String, required: true },
    enabled: { type: Boolean, default: true },
    createdAt: { type: Date, default: () => new Date() },
    lastUsedAt: { type: Date, default: null },
  },
  { _id: false },
);

/**
 * Admin Test Mode — a single GLOBAL document, kept apart from Settings so that
 * turning it on and off can never disturb the store's real configuration.
 */
const testModeSchema = new Schema(
  {
    _id: { type: String, default: "GLOBAL" },
    enabled: { type: Boolean, default: false },
    // Customer accounts (lower-cased emails) that see and can buy test products.
    testerEmails: { type: [String], default: [] },
    // Which Razorpay keys test orders are charged through:
    //   test – RAZORPAY_TEST_* keys, no real money (Razorpay's test checkout)
    //   live – the store's live keys, real money (₹10 / ₹20), refunded for real
    gateway: { type: String, enum: ["test", "live"], default: "test" },
    // Fixed-code sign-in accounts (see testAccountSchema). Every enabled one is
    // also a tester while Test Mode is on.
    testAccounts: { type: [testAccountSchema], default: [] },
    // Set once the old REVIEWER_EMAIL / REVIEWER_OTP env login has been moved
    // into testAccounts, so deleting every test account never re-seeds it.
    testAccountsSeededAt: { type: Date, default: null },
    updatedBy: { type: String, default: null },
  },
  { timestamps: true, versionKey: false },
);

const TestModeConfig =
  mongoose.models.TestModeConfig || mongoose.model("TestModeConfig", testModeSchema, "test_mode_config");
export default TestModeConfig;
