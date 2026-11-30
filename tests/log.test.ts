import { test } from "node:test";
import assert from "node:assert/strict";
import { Logger, maskPhone } from "../src/log";

test("maskPhone keeps only the last 3 digits", () => {
  assert.equal(maskPhone("+9779812345621"), "**********621");
  assert.equal(maskPhone("981-234-5621"), "*******621");
  assert.equal(maskPhone("12"), "***");
  assert.equal(maskPhone(""), "***");
  assert.equal(maskPhone(null), "***");
  assert.ok(!maskPhone("+9779812345621").includes("9812345"));
});

test("logger emits one JSON line with level, ts, event, callId, latency", () => {
  const lines: string[] = [];
  const log = new Logger((l) => lines.push(l));
  log.alert("latency_breach", { callId: "c1", latencyMs: 2100 });
  assert.equal(lines.length, 1);
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.level, "alert");
  assert.equal(rec.event, "latency_breach");
  assert.equal(rec.callId, "c1");
  assert.equal(rec.latencyMs, 2100);
  assert.ok(typeof rec.ts === "string" && !Number.isNaN(Date.parse(rec.ts)));
});
