const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;

export const isValidEmail = (email) => typeof email === "string" && EMAIL.test(email);

/**
 * Lowercase + trim. Every read and write of an email goes through this: the
 * unique index on `users.email` is case-sensitive, so "A@x.com" and "a@x.com"
 * would otherwise be two accounts that can never both log in.
 */
export const normalizeEmail = (email) => String(email ?? "").trim().toLowerCase();

/**
 * vagheladharmesh2004@gmail.com → vag***@gmail.com
 *
 * Shown on the OTP screen so the user can confirm they typed the right address
 * without the response leaking a full address to anyone probing the endpoint.
 */
export const maskEmail = (email) => {
  const value = normalizeEmail(email);
  const at = value.lastIndexOf("@");
  if (at < 1) return value;
  const local = value.slice(0, at);
  const domain = value.slice(at);
  if (local.length <= 3) return `${local[0] ?? ""}***${domain}`;
  return `${local.slice(0, 3)}***${domain}`;
};
