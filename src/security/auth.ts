import * as crypto from "node:crypto";

/**
 * Security primitives for Open-Call.
 *
 * - Bearer auth for the phone/device channel (timing-safe compare).
 * - HMAC-SHA256 verification for webhooks (timing-safe compare).
 * - A small in-memory sliding-window rate limiter.
 *
 * All comparisons that involve secrets use crypto.timingSafeEqual on
 * equal-length buffers. Length mismatches are handled by comparing
 * fixed-length digests so we never throw and never short-circuit on
 * the secret's length in a useful way.
 */

function timingSafeStringEqual(a: string, b: string): boolean {
  const digestA = crypto.createHash("sha256").update(a, "utf8").digest();
  const digestB = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(digestA, digestB);
}

/** Extract the token from an `Authorization: Bearer <token>` header value. */
export function extractBearerToken(authorizationHeader: string | undefined | null): string | null {
  if (!authorizationHeader) return null;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  return match ? match[1].trim() : null;
}

/** True when the request carries the expected bearer token. Fails closed. */
export function checkBearerToken(
  authorizationHeader: string | undefined | null,
  expectedSecret: string | undefined | null,
): boolean {
  if (!expectedSecret) return false; // no secret configured -> deny
  const token = extractBearerToken(authorizationHeader);
  if (!token) return false;
  return timingSafeStringEqual(token, expectedSecret);
}

/** Compute the hex HMAC-SHA256 of a payload. */
export function computeWebhookSignature(payload: string | Buffer, secret: string): string {
  return crypto.createHmac("sha256", secret).update(payload).digest("hex");
}

/**
 * Verify a webhook signature. Accepts a bare hex digest or a
 * `sha256=<hex>` prefixed value. Fails closed on anything malformed.
 */
export function verifyWebhookSignature(
  payload: string | Buffer,
  signature: string | undefined | null,
  secret: string | undefined | null,
): boolean {
  if (!secret || !signature) return false;
  const provided = signature.trim().replace(/^sha256=/i, "").toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(provided)) return false;
  const expected = computeWebhookSignature(payload, secret);
  return timingSafeStringEqual(provided, expected);
}

/** Sliding-window rate limiter, keyed (e.g. by device id or caller number). */
export class RateLimiter {
  private readonly hits = new Map<string, number[]>();

  constructor(
    private readonly maxRequests: number,
    private readonly windowMs: number,
  ) {
    if (maxRequests <= 0 || windowMs <= 0) {
      throw new Error("RateLimiter requires positive maxRequests and windowMs");
    }
  }

  /** Returns true and records the hit when allowed; false when over limit. */
  allow(key: string, nowMs: number = Date.now()): boolean {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    if (recent.length >= this.maxRequests) {
      this.hits.set(key, recent);
      return false;
    }
    recent.push(nowMs);
    this.hits.set(key, recent);
    return true;
  }

  /** How many requests remain in the current window for a key. */
  remaining(key: string, nowMs: number = Date.now()): number {
    const cutoff = nowMs - this.windowMs;
    const recent = (this.hits.get(key) ?? []).filter((t) => t > cutoff);
    return Math.max(0, this.maxRequests - recent.length);
  }

  reset(key?: string): void {
    if (key === undefined) this.hits.clear();
    else this.hits.delete(key);
  }
}
