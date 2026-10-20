import test from "node:test";
import assert from "node:assert/strict";
import { normalizePurpose } from "./uploads.service.js";

// The admin panel used to post a `folder` name ("banners") where the service
// expects a purpose ("banner"), which 400'd every banner image upload.
test("folder names from older admin builds map onto a valid purpose", () => {
  assert.equal(normalizePurpose("banners"), "banner");
  assert.equal(normalizePurpose("products"), "product-image");
  assert.equal(normalizePurpose("categories"), "category-icon");
  assert.equal(normalizePurpose("notifications"), "notification-image");
});

test("a purpose is passed through, case and padding tolerant", () => {
  assert.equal(normalizePurpose("banner"), "banner");
  assert.equal(normalizePurpose(" Banner "), "banner");
  assert.equal(normalizePurpose("review-attachment"), "review-attachment");
});

test("anything else is left alone so upload() still rejects it", () => {
  assert.equal(normalizePurpose("nonsense"), "nonsense");
  assert.equal(normalizePurpose(undefined), "");
  assert.equal(normalizePurpose(null), "");
});
