import { test, describe, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

import {
  fetchRemoteImage,
  isPrivateAddress,
  normalizeImageLink,
  sniffImage,
} from "./remoteImage.service.js";

const PNG = Buffer.concat([Buffer.from("89504e470d0a1a0a", "hex"), Buffer.alloc(16)]);
const JPG = Buffer.concat([Buffer.from("ffd8ffe0", "hex"), Buffer.alloc(16)]);

describe("addresses a CSV image link may not reach", () => {
  test("private, loopback, link-local and metadata addresses are refused", () => {
    for (const a of ["10.0.0.5", "127.0.0.1", "169.254.169.254", "172.16.3.4", "192.168.1.1", "100.64.0.1", "0.0.0.0", "::1", "fd12::1", "fe80::1", "::ffff:10.0.0.1"]) {
      assert.equal(isPrivateAddress(a), true, a);
    }
  });
  test("public addresses are allowed", () => {
    for (const a of ["8.8.8.8", "142.250.183.14", "2606:4700:4700::1111"]) assert.equal(isPrivateAddress(a), false, a);
  });
});

describe("share links", () => {
  test("Google Drive view / open links become direct downloads", () => {
    const want = "https://drive.google.com/uc?export=download&id=1AbCdEfGhIjKlMnOp";
    assert.equal(normalizeImageLink("https://drive.google.com/file/d/1AbCdEfGhIjKlMnOp/view?usp=sharing"), want);
    assert.equal(normalizeImageLink("https://drive.google.com/open?id=1AbCdEfGhIjKlMnOp"), want);
  });
  test("Dropbox links download the file instead of the preview page", () => {
    assert.equal(normalizeImageLink("https://www.dropbox.com/s/abc/pen.jpg?dl=0"), "https://www.dropbox.com/s/abc/pen.jpg?dl=1");
  });
  test("www. links get https://; other links are left alone", () => {
    assert.equal(normalizeImageLink("www.example.com/a.jpg"), "https://www.example.com/a.jpg");
    assert.equal(normalizeImageLink("https://res.cloudinary.com/x/image/upload/w_400,h_400/a.jpg"), "https://res.cloudinary.com/x/image/upload/w_400,h_400/a.jpg");
  });
});

describe("file signatures decide, not the Content-Type", () => {
  test("JPG / PNG / WEBP are accepted, others named", () => {
    assert.equal(sniffImage(JPG).mime, "image/jpeg");
    assert.equal(sniffImage(PNG).mime, "image/png");
    assert.equal(sniffImage(Buffer.from("RIFF0000WEBPVP8 ")).mime, "image/webp");
    assert.equal(sniffImage(Buffer.from("GIF89a....")).unsupported, "a GIF");
    assert.equal(sniffImage(Buffer.from("<!DOCTYPE html><html>")).webPage, true);
  });
});

describe("downloading", () => {
  let server;
  let base;
  before(async () => {
    server = http.createServer((req, res) => {
      if (req.url === "/a.png") return res.writeHead(200, { "content-type": "application/octet-stream" }).end(PNG);
      if (req.url === "/moved") return res.writeHead(302, { location: "/a.png" }).end();
      if (req.url === "/page") return res.writeHead(200, { "content-type": "text/html" }).end("<!doctype html><p>hi");
      if (req.url === "/big") return res.writeHead(200).end(Buffer.alloc(5 * 1024 * 1024 + 1));
      if (req.url === "/private") return res.writeHead(403).end();
      return res.writeHead(404).end();
    });
    await new Promise((ok) => server.listen(0, "127.0.0.1", ok));
    base = `http://127.0.0.1:${server.address().port}`;
  });
  after(() => server.close());
  const local = { allowPrivateHosts: true };

  test("downloads an image, following redirects", async () => {
    const img = await fetchRemoteImage(`${base}/moved`, local);
    assert.equal(img.mime, "image/png");
    assert.equal(img.buffer.length, PNG.length);
  });

  test("each failure has a message an admin can act on", async () => {
    await assert.rejects(fetchRemoteImage(`${base}/page`, local), /opens a web page, not an image/);
    await assert.rejects(fetchRemoteImage(`${base}/big`, local), /larger than 5 MB/);
    await assert.rejects(fetchRemoteImage(`${base}/private`, local), /isn't public \(403\).*Anyone with the link/);
    await assert.rejects(fetchRemoteImage(`${base}/nope`, local), /nothing was found at the link \(404\)/);
    await assert.rejects(fetchRemoteImage("ftp://example.com/a.png"), /only http:\/\/ and https:\/\//);
  });

  test("the server's own network is off limits, by IP or by name", async () => {
    await assert.rejects(fetchRemoteImage(`${base}/a.png`), /private or local address/);
    await assert.rejects(fetchRemoteImage("http://localhost:9/a.png"), /private or local address/);
    await assert.rejects(fetchRemoteImage("http://169.254.169.254/latest/meta-data"), /private or local address/);
  });
});
