import dns from "node:dns";
import http from "node:http";
import https from "node:https";
import net from "node:net";

/**
 * Downloads a product image from a link in a CSV import, so the catalogue
 * doesn't depend on someone else's server (a supplier's site, a shared Drive
 * file) staying up.
 *
 * The link comes from a spreadsheet, so the request is fenced in:
 *  - http(s) only, and never to a private, loopback or link-local address: the
 *    address is checked when the connection is made (not just once up front),
 *    including after every redirect, so a link can't be used to reach the
 *    server's own network;
 *  - at most MAX_REDIRECTS redirects, MAX_BYTES of body, TIMEOUT_MS overall;
 *  - the bytes must really be a JPG, PNG or WEBP. Whatever the server claims
 *    as its Content-Type (Drive says application/octet-stream), the file's
 *    own signature decides.
 *
 * Errors are ImageFetchError with a message meant for the admin.
 */

export const MAX_BYTES = 5 * 1024 * 1024;
const TIMEOUT_MS = 20_000;
const MAX_REDIRECTS = 5;

export class ImageFetchError extends Error {
  constructor(message, code = "IMAGE_FETCH_FAILED") {
    super(message);
    this.name = "ImageFetchError";
    this.code = code;
  }
}

// ── addresses a link may not reach ──────────────────────────────────────────

const blocked = new net.BlockList();
for (const [addr, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10], // carrier-grade NAT
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, cloud metadata
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3], // multicast + reserved
]) {
  blocked.addSubnet(addr, prefix, "ipv4");
}
for (const [addr, prefix] of [
  ["::", 128],
  ["::1", 128],
  ["64:ff9b::", 96], // NAT64
  ["2002::", 16], // 6to4 (can wrap an IPv4 address)
  ["fc00::", 7], // unique local
  ["fe80::", 10], // link-local
  ["ff00::", 8], // multicast
]) {
  blocked.addSubnet(addr, prefix, "ipv6");
}

/** True for addresses that aren't on the public internet. */
export const isPrivateAddress = (address) => {
  const family = net.isIP(address);
  if (family === 4) return blocked.check(address, "ipv4");
  if (family === 6) {
    const mapped = address.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
    if (mapped) return blocked.check(mapped[1], "ipv4");
    return blocked.check(address, "ipv6");
  }
  return true; // not an IP at all: refuse
};

const privateHostError = () =>
  new ImageFetchError("the link points to a private or local address, which isn't allowed", "IMAGE_LINK_PRIVATE");

/** dns.lookup that refuses private answers; runs when the socket connects. */
const safeLookup = (hostname, options, callback) => {
  dns.lookup(hostname, { ...options, all: true }, (err, addresses) => {
    if (err) return callback(err);
    if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) {
      return callback(privateHostError());
    }
    if (options?.all) return callback(null, addresses);
    return callback(null, addresses[0].address, addresses[0].family);
  });
};

// ── share links → direct download links ─────────────────────────────────────

/**
 * Turns the links people paste from Google Drive and Dropbox into links that
 * return the file itself instead of a preview page:
 *   drive.google.com/file/d/<id>/view?usp=sharing → drive.google.com/uc?export=download&id=<id>
 *   dropbox.com/…?dl=0                            → …?dl=1
 * "www.example.com/a.jpg" gets https:// in front. Anything else is returned
 * as given.
 */
export const normalizeImageLink = (raw) => {
  let link = String(raw ?? "").trim().replace(/^<|>$/g, "");
  if (/^www\./i.test(link)) link = `https://${link}`;
  let url;
  try {
    url = new URL(link);
  } catch {
    return link;
  }
  const host = url.hostname.toLowerCase();
  if (host === "drive.google.com" || host === "docs.google.com") {
    const id = url.pathname.match(/\/(?:file\/)?d\/([\w-]{10,})/)?.[1] ?? url.searchParams.get("id");
    if (id) return `https://drive.google.com/uc?export=download&id=${id}`;
  }
  if (host === "www.dropbox.com" || host === "dropbox.com") {
    url.searchParams.delete("dl");
    url.searchParams.set("dl", "1");
    return url.toString();
  }
  return url.toString();
};

// ── what the bytes are ──────────────────────────────────────────────────────

/** The image type from the file's own signature, or a reason it isn't usable. */
export const sniffImage = (buf) => {
  const b = buf.subarray(0, 16);
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return { mime: "image/jpeg", ext: "jpg" };
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    return { mime: "image/png", ext: "png" };
  }
  if (b.subarray(0, 4).toString("latin1") === "RIFF" && b.subarray(8, 12).toString("latin1") === "WEBP") {
    return { mime: "image/webp", ext: "webp" };
  }
  const head = buf.subarray(0, 512).toString("utf8").trimStart().toLowerCase();
  if (b.subarray(0, 4).toString("latin1") === "GIF8") return { unsupported: "a GIF" };
  if (/^ftyp(heic|heix|mif1|msf1|hevc)/.test(b.subarray(4, 12).toString("latin1"))) {
    return { unsupported: "a HEIC photo (iPhone format)" };
  }
  if (head.startsWith("<svg") || (head.startsWith("<?xml") && head.includes("<svg"))) return { unsupported: "an SVG" };
  if (head.startsWith("<!doctype html") || head.startsWith("<html") || head.startsWith("<")) return { webPage: true };
  return { unsupported: "not an image file" };
};

// ── the download ────────────────────────────────────────────────────────────

const statusMessage = (status) => {
  if (status === 401 || status === 403) {
    return `the link isn't public (${status}). For Google Drive, share the file as "Anyone with the link"`;
  }
  if (status === 404 || status === 410) return `nothing was found at the link (${status})`;
  if (status === 429) return "the website refused because of too many downloads (429); try again later";
  return `the website answered with an error (${status})`;
};

const networkMessage = (err) => {
  if (err instanceof ImageFetchError) return err;
  const code = err?.code;
  if (code === "ENOTFOUND" || code === "EAI_AGAIN") return new ImageFetchError("the website in the link couldn't be found");
  if (code === "ECONNREFUSED") return new ImageFetchError("the website refused the connection");
  if (code === "ETIMEDOUT" || code === "ESOCKETTIMEDOUT") return new ImageFetchError("the download took too long");
  if (code === "CERT_HAS_EXPIRED" || /CERT|SSL|TLS/.test(String(code))) {
    return new ImageFetchError("the website's security certificate isn't valid");
  }
  return new ImageFetchError(`the download failed (${code ?? err?.message ?? "network error"})`);
};

const getOnce = (url, { allowPrivateHosts, deadline, maxBytes }) =>
  new Promise((resolve, reject) => {
    const lib = url.protocol === "https:" ? https : http;
    const remaining = deadline - Date.now();
    if (remaining <= 0) return reject(new ImageFetchError("the download took too long"));
    const req = lib.get(
      url,
      {
        lookup: allowPrivateHosts ? undefined : safeLookup,
        headers: {
          "user-agent": "Mozilla/5.0 (compatible; CarnetCatalogImport/1.0)",
          accept: "image/webp,image/png,image/jpeg,image/*;q=0.8,*/*;q=0.5",
          "accept-encoding": "identity",
        },
        timeout: remaining,
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status >= 300 && status < 400 && res.headers.location) {
          res.resume();
          return resolve({ redirect: res.headers.location });
        }
        if (status < 200 || status >= 300) {
          res.resume();
          return reject(new ImageFetchError(statusMessage(status), "IMAGE_LINK_HTTP_ERROR"));
        }
        const declared = Number(res.headers["content-length"]);
        if (Number.isFinite(declared) && declared > maxBytes) {
          res.destroy();
          return reject(new ImageFetchError("the image is larger than 5 MB", "IMAGE_TOO_LARGE"));
        }
        const chunks = [];
        let size = 0;
        res.on("data", (chunk) => {
          size += chunk.length;
          if (size > maxBytes) {
            res.destroy();
            reject(new ImageFetchError("the image is larger than 5 MB", "IMAGE_TOO_LARGE"));
            return;
          }
          chunks.push(chunk);
        });
        res.on("end", () => resolve({ body: Buffer.concat(chunks) }));
        res.on("error", (e) => reject(networkMessage(e)));
      },
    );
    // `timeout` only covers an idle socket; this caps the whole download.
    const timer = setTimeout(
      () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })),
      remaining,
    );
    req.on("close", () => clearTimeout(timer));
    req.on("timeout", () => req.destroy(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    req.on("error", (e) => reject(networkMessage(e)));
  });

/**
 * The image at `link` as { buffer, mime, ext, url }. `allowPrivateHosts` is
 * for tests that serve images from localhost.
 */
export const fetchRemoteImage = async (
  link,
  { allowPrivateHosts = false, maxBytes = MAX_BYTES, timeoutMs = TIMEOUT_MS } = {},
) => {
  let url;
  try {
    url = new URL(normalizeImageLink(link));
  } catch {
    throw new ImageFetchError("it isn't a valid web link", "IMAGE_LINK_INVALID");
  }
  const deadline = Date.now() + timeoutMs;
  for (let hop = 0; hop <= MAX_REDIRECTS; hop += 1) {
    if (url.protocol !== "https:" && url.protocol !== "http:") {
      throw new ImageFetchError("only http:// and https:// links can be downloaded", "IMAGE_LINK_INVALID");
    }
    if (url.username || url.password) throw new ImageFetchError("links with a user name or password aren't allowed");
    // An IP written in the link skips DNS, so check it here.
    const literal = url.hostname.replace(/^\[|\]$/g, "");
    if (net.isIP(literal) && !allowPrivateHosts && isPrivateAddress(literal)) throw privateHostError();

    // eslint-disable-next-line no-await-in-loop
    const res = await getOnce(url, { allowPrivateHosts, deadline, maxBytes });
    if (res.redirect) {
      url = new URL(res.redirect, url);
      continue;
    }
    const kind = sniffImage(res.body);
    if (kind.mime) return { buffer: res.body, mime: kind.mime, ext: kind.ext, url: url.toString() };
    if (kind.webPage) {
      throw new ImageFetchError(
        "the link opens a web page, not an image. Use a direct image link (right-click the picture → Copy image address)",
        "IMAGE_LINK_NOT_IMAGE",
      );
    }
    throw new ImageFetchError(`the file is ${kind.unsupported}; use JPG, PNG or WEBP`, "IMAGE_UNSUPPORTED");
  }
  throw new ImageFetchError("the link redirects too many times");
};
