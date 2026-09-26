const E164 = /^\+[1-9]\d{6,14}$/;

export const isValidE164 = (phone) => typeof phone === "string" && E164.test(phone);

export const maskPhone = (phone) => {
  if (!phone || phone.length < 6) return phone;
  // +91 9876543210  →  +91987 *** *210
  const cc = phone.slice(0, 3);
  const head = phone.slice(3, 6);
  const tail = phone.slice(-3);
  return `${cc}${head} *** *${tail}`;
};

/**
 * SMS providers want the bare international number, without the leading "+":
 * +919876543210 → 919876543210. We keep E.164 everywhere internally; this is
 * applied only at the provider HTTP boundary.
 */
export const toMsisdn = (phone) => String(phone ?? "").replace(/^\+/, "");
