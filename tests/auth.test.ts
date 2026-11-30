import { test } from "node:test";
import assert from "node:assert/strict";
import {
  checkBearerToken,
  computeWebhookSignature,
  verifyWebhookSignature,
  RateLimiter,
} from "../src/security/auth";

test("bearer token: correct passes, wrong/missing/malformed fail closed", () => {
  const secret = "a-long-random-device-secret";
  assert.equal(checkBearerToken(`Bearer ${secret}`, secret), true);
  assert.equal(checkBearerToken("Bearer wrong-token", secret), false);
  assert.equal(checkBearerToken(undefined, secret), false);
  assert.equal(checkBearerToken(secret, secret), false); // missing Bearer scheme
  assert.equal(checkBearerToken(`Bearer ${secret}`, undefined), false); // no secret configured
  assert.equal(checkBearerToken(`Bearer ${secret}`, ""), false);
});

test("webhook HMAC-SHA256: valid signature passes", () => {
  const payload = JSON.stringify({ event: "call.ended", id: 42 });
  const secret = "webhook-secret";
  const sig = computeWebhookSignature(payload, secret);
  assert.equal(verifyWebhookSignature(payload, sig, secret), true);
  assert.equal(verifyWebhookSignature(payload, `sha256=${sig}`, secret), true);
});

test("webhook HMAC-SHA256: tampered payload, wrong secret, garbage all fail", () => {
  const payload = JSON.stringify({ event: "call.ended", id: 42 });
  const secret = "webhook-secret";
  const sig = computeWebhookSignature(payload, secret);
  assert.equal(verifyWebhookSignature(payload + " ", sig, secret), false);
  assert.equal(verifyWebhookSignature(payload, sig, "other-secret"), false);
  assert.equal(verifyWebhookSignature(payload, "not-hex", secret), false);
  assert.equal(verifyWebhookSignature(payload, undefined, secret), false);
  assert.equal(verifyWebhookSignature(payload, sig, undefined), false);
});

test("rate limiter allows up to the cap, then blocks, then recovers after the window", () => {
  const limiter = new RateLimiter(3, 60_000);
  const t0 = 1_000_000;
  assert.equal(limiter.allow("caller-a", t0), true);
  assert.equal(limiter.allow("caller-a", t0 + 1), true);
  assert.equal(limiter.allow("caller-a", t0 + 2), true);
  assert.equal(limiter.allow("caller-a", t0 + 3), false);
  // A different key is unaffected.
  assert.equal(limiter.allow("caller-b", t0 + 3), true);
  // After the window slides past, the key is allowed again.
  assert.equal(limiter.allow("caller-a", t0 + 60_001), true);
});
