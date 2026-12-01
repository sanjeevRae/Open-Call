import { test } from "node:test";
import assert from "node:assert/strict";
import { ModelRouter, isAsyncRole, LIVE_CANDIDATES, ASYNC_MODELS } from "../src/ai/modelRouter";

function fakeClock(start = 1_000_000) {
  let now = start;
  return {
    now: () => now,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

test("primary selection: gemini-3.8-live is picked first", () => {
  const router = new ModelRouter();
  assert.equal(router.selectModel(), "gemini-3.8-live");
  const status = router.getStatus();
  assert.equal(status[0].id, "gemini-3.8-live");
  assert.equal(status[0].role, "primary");
  assert.equal(status[0].sessionsUsed, 1);
  assert.equal(status[0].available, true);
});

test("candidate order matches the diagram flowchart", () => {
  assert.deepEqual(
    LIVE_CANDIDATES.map((c) => c.id),
    ["gemini-3.8-live", "gemini-3.1-flash-live-preview", "gemini-2.5-flash-native-audio-preview-12-2025", "local"],
  );
});

test("429 on the primary -> failover to backup1 (gemini-3.1-flash-live-preview)", () => {
  const router = new ModelRouter();
  assert.equal(router.getModelForCall("call-1"), "gemini-3.8-live");
  const next = router.failoverCall("call-1", "429");
  assert.equal(next, "gemini-3.1-flash-live-preview");
  assert.equal(router.pinnedModel("call-1"), "gemini-3.1-flash-live-preview");
  const primary = router.getStatus().find((m) => m.id === "gemini-3.8-live");
  assert.equal(primary?.health, "unhealthy");
  assert.equal(primary?.lastError, "429");
});

test("all models down -> null, so the caller safe-fallbacks", () => {
  const router = new ModelRouter(); // local AI disabled by default
  router.reportFailure("gemini-3.8-live", "5xx");
  router.reportFailure("gemini-3.1-flash-live-preview", "timeout");
  router.reportFailure("gemini-2.5-flash-native-audio-preview-12-2025", "disconnect");
  assert.equal(router.selectModel(), null);
  assert.equal(router.getModelForCall("call-x"), null);
});

test("cooldown expiry re-admits the primary (fake clock)", () => {
  const clock = fakeClock();
  const router = new ModelRouter({ cooldownMs: 60_000, now: clock.now });
  router.reportFailure("gemini-3.8-live", "429");
  assert.equal(router.selectModel(), "gemini-3.1-flash-live-preview");
  clock.advance(59_999);
  assert.equal(router.isAvailable("gemini-3.8-live"), false);
  clock.advance(2);
  assert.equal(router.isAvailable("gemini-3.8-live"), true);
  assert.equal(router.selectModel(), "gemini-3.8-live");
});

test("reportSuccess marks healthy and clears the error/cooldown", () => {
  const clock = fakeClock();
  const router = new ModelRouter({ cooldownMs: 60_000, now: clock.now });
  router.reportFailure("gemini-3.8-live", "timeout");
  assert.equal(router.isAvailable("gemini-3.8-live"), false);
  router.reportSuccess("gemini-3.8-live");
  assert.equal(router.isAvailable("gemini-3.8-live"), true);
  const status = router.getStatus().find((m) => m.id === "gemini-3.8-live");
  assert.equal(status?.health, "healthy");
  assert.equal(status?.lastError, null);
});

test("quota cap skips a model", () => {
  const router = new ModelRouter({ quotaCaps: { "gemini-3.8-live": 1 } });
  assert.equal(router.selectModel(), "gemini-3.8-live"); // consumes the one slot
  assert.equal(router.selectModel(), "gemini-3.1-flash-live-preview"); // primary now at cap
  const primary = router.getStatus().find((m) => m.id === "gemini-3.8-live");
  assert.equal(primary?.quotaCap, 1);
  assert.equal(primary?.available, false);
  assert.equal(primary?.unavailableReason, "quota cap reached");
});

test("per-call stickiness: same model until explicit failover", () => {
  const router = new ModelRouter();
  const first = router.getModelForCall("call-9");
  assert.equal(first, "gemini-3.8-live");
  // Other models changing health must not move a pinned call.
  router.reportSuccess("gemini-3.1-flash-live-preview");
  router.reportFailure("gemini-2.5-flash-native-audio-preview-12-2025", "other");
  assert.equal(router.getModelForCall("call-9"), "gemini-3.8-live");
  assert.equal(router.getModelForCall("call-9"), "gemini-3.8-live");
  // Only the explicit failover advances it.
  assert.equal(router.failoverCall("call-9", "disconnect"), "gemini-3.1-flash-live-preview");
  assert.equal(router.getModelForCall("call-9"), "gemini-3.1-flash-live-preview");
  router.endCall("call-9");
  assert.equal(router.pinnedModel("call-9"), null);
});

test("failover exhausts the pool -> null (safe fallback), pin released", () => {
  const router = new ModelRouter(); // local disabled
  assert.equal(router.getModelForCall("call-z"), "gemini-3.8-live");
  assert.equal(router.failoverCall("call-z", "5xx"), "gemini-3.1-flash-live-preview");
  assert.equal(router.failoverCall("call-z", "5xx"), "gemini-2.5-flash-native-audio-preview-12-2025");
  assert.equal(router.failoverCall("call-z", "5xx"), null);
  assert.equal(router.pinnedModel("call-z"), null);
});

test("local candidate is selectable only when enabled", () => {
  const clock = fakeClock();
  const off = new ModelRouter({ now: clock.now });
  off.reportFailure("gemini-3.8-live", "5xx");
  off.reportFailure("gemini-3.1-flash-live-preview", "5xx");
  off.reportFailure("gemini-2.5-flash-native-audio-preview-12-2025", "5xx");
  assert.equal(off.selectModel(), null);

  const on = new ModelRouter({ localAiEnabled: true, now: clock.now });
  on.reportFailure("gemini-3.8-live", "5xx");
  on.reportFailure("gemini-3.1-flash-live-preview", "5xx");
  on.reportFailure("gemini-2.5-flash-native-audio-preview-12-2025", "5xx");
  assert.equal(on.selectModel(), "local");
});

test("async roles are never selected for live calls", () => {
  for (const model of ASYNC_MODELS) assert.equal(isAsyncRole(model.id), true);
  assert.equal(isAsyncRole("gemini-3.8-live"), false);
  assert.equal(isAsyncRole("local"), false);
  const router = new ModelRouter({ localAiEnabled: true });
  const picked = new Set<string | null>();
  for (let i = 0; i < 10; i++) picked.add(router.selectModel());
  for (const model of ASYNC_MODELS) assert.equal(picked.has(model.id), false);
  assert.throws(() => router.reportFailure("gemini-3.8-extended-thinking", "5xx"), /Unknown live model/);
});
