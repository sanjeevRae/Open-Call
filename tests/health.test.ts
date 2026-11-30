import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer, healthLatencyShape } from "../src/index";
import { loadConfig } from "../src/config";
import { LatencyTracker } from "../src/latency/tracker";

test("healthLatencyShape reports turns/median/p95/max/breaches", () => {
  const tracker = new LatencyTracker();
  assert.deepEqual(healthLatencyShape(tracker), {
    turns: 0,
    medianMs: 0,
    p95Ms: 0,
    maxMs: 0,
    breaches: 0,
  });
  tracker.recordLatency(500);
  tracker.recordLatency(900);
  tracker.recordLatency(2400);
  const shape = healthLatencyShape(tracker);
  assert.equal(shape.turns, 3);
  assert.equal(shape.medianMs, 900);
  assert.equal(shape.maxMs, 2400);
  assert.equal(shape.breaches, 1);
});

test("GET /health returns latency stats and uptime", async () => {
  const tracker = new LatencyTracker();
  tracker.recordLatency(700);
  const server = createServer(loadConfig({}), { tracker });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  try {
    const addr = server.address();
    assert.ok(addr && typeof addr === "object");
    const res = await fetch(`http://127.0.0.1:${addr.port}/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.status, "ok");
    assert.equal(body.latency.turns, 1);
    assert.equal(body.latency.medianMs, 700);
    assert.equal(typeof body.uptimeSec, "number");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
