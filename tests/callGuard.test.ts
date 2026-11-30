import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CallGuard, parseAllowlist } from "../src/security/callGuard";

const T0 = Date.UTC(2026, 10, 30, 10, 0, 0); // 2026-11-30 10:00 UTC

test("allowlist: exact hit passes, miss is refused, prefix rule passes", () => {
  const guard = new CallGuard({
    allowlist: ["+9779811111111"],
    prefixes: ["+9779851"],
    dailyCap: 100,
    now: () => T0,
  });
  assert.deepEqual(guard.check("+9779811111111"), { allowed: true });
  assert.deepEqual(guard.check("+9779851000000"), { allowed: true });
  assert.deepEqual(guard.check("+9779899999999"), { allowed: false, reason: "not-allowlisted" });
  // check() must not consume budget
  assert.equal(guard.callsToday(), 0);
});

test("daily cap is enforced and rolls over at UTC midnight (fake clock)", () => {
  let now = T0;
  const guard = new CallGuard({ allowlist: ["+9779811111111"], dailyCap: 2, now: () => now });
  guard.record("+9779811111111");
  guard.record("+9779811111111");
  assert.deepEqual(guard.check("+9779811111111"), { allowed: false, reason: "daily-cap" });

  now = Date.UTC(2026, 11, 1, 0, 0, 1); // next UTC day
  assert.equal(guard.callsToday(), 0);
  assert.deepEqual(guard.check("+9779811111111"), { allowed: true });
});

test("per-minute rate limit is enforced", () => {
  let now = T0;
  const guard = new CallGuard({
    allowlist: ["+9779811111111"],
    dailyCap: 100,
    callsPerMinute: 2,
    now: () => now,
  });
  guard.record("+9779811111111");
  guard.record("+9779811111111");
  assert.deepEqual(guard.check("+9779811111111"), { allowed: false, reason: "rate" });
  now += 61_000;
  assert.deepEqual(guard.check("+9779811111111"), { allowed: true });
});

test("persisted daily counts survive a restart (new instance, same file)", () => {
  const dir = mkdtempSync(join(tmpdir(), "callguard-"));
  const persistPath = join(dir, "counts.json");
  try {
    const first = new CallGuard({ allowlist: ["+9779811111111"], dailyCap: 2, now: () => T0, persistPath });
    first.record("+9779811111111");
    first.record("+9779811111111");
    // Simulated restart: a fresh instance must still see the cap as hit.
    const second = new CallGuard({ allowlist: ["+9779811111111"], dailyCap: 2, now: () => T0, persistPath });
    assert.equal(second.callsToday(), 2);
    assert.deepEqual(second.check("+9779811111111"), { allowed: false, reason: "daily-cap" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("parseAllowlist splits and trims an env value", () => {
  assert.deepEqual(parseAllowlist(" +9779811111111, +9779822222222 ,"), [
    "+9779811111111",
    "+9779822222222",
  ]);
  assert.deepEqual(parseAllowlist(""), []);
  assert.deepEqual(parseAllowlist(undefined), []);
});
