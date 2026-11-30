import { test } from "node:test";
import assert from "node:assert/strict";
import { LatencyTracker } from "../src/latency/tracker";

test("empty tracker reports zeros and is not within budget", () => {
  const t = new LatencyTracker();
  const s = t.getStats();
  assert.equal(s.count, 0);
  assert.equal(s.medianMs, 0);
  assert.equal(s.p95Ms, 0);
  assert.equal(t.isWithinBudget(), false);
});

test("median and p95 use nearest-rank", () => {
  const t = new LatencyTracker();
  // 20 values: 100, 200, ..., 2000
  for (let i = 1; i <= 20; i++) t.recordLatency(i * 100);
  const s = t.getStats();
  assert.equal(s.count, 20);
  assert.equal(s.medianMs, 1000); // rank ceil(0.5*20)=10 -> 1000
  assert.equal(s.p95Ms, 1900); // rank ceil(0.95*20)=19 -> 1900
  assert.equal(s.maxMs, 2000);
  assert.equal(s.meanMs, 1050);
});

test("median of an odd count is the middle value", () => {
  const t = new LatencyTracker();
  [300, 100, 200].forEach((v) => t.recordLatency(v));
  assert.equal(t.getStats().medianMs, 200);
});

test("recordTurn computes latency from timestamps", () => {
  const t = new LatencyTracker();
  const rec = t.recordTurn(10_000, 11_250);
  assert.equal(rec.latencyMs, 1250);
  assert.equal(t.getStats().count, 1);
});

test("budget check: p95 <= 2000 ms passes, above fails", () => {
  const ok = new LatencyTracker();
  for (let i = 0; i < 20; i++) ok.recordLatency(1500);
  assert.equal(ok.isWithinBudget(), true);
  assert.equal(ok.getStats().withinBudgetPct, 100);

  const bad = new LatencyTracker();
  for (let i = 0; i < 20; i++) bad.recordLatency(2500);
  assert.equal(bad.isWithinBudget(), false);
  assert.equal(bad.getStats().withinBudgetPct, 0);
});

test("negative / non-finite latencies are rejected", () => {
  const t = new LatencyTracker();
  assert.throws(() => t.recordLatency(-1));
  assert.throws(() => t.recordLatency(Number.NaN));
});
