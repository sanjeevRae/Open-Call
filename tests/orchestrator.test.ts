import { test } from "node:test";
import assert from "node:assert/strict";
import { CallOrchestrator } from "../src/call/orchestrator";
import { FakePhone, FakeGeminiSession } from "./fakes";
import { Logger } from "../src/log";
import { FRAME_BYTES } from "../src/audio/audioBridge";

function silentLogger() {
  const lines: string[] = [];
  return { logger: new Logger((l) => lines.push(l)), lines };
}

function setup(delayMs = 5) {
  const phone = new FakePhone();
  const gemini = new FakeGeminiSession({ delayMs });
  const { logger, lines } = silentLogger();
  const orch = new CallOrchestrator({ phone, gemini, logger, callId: "test-call" });
  orch.startRinging();
  orch.activate();
  return { phone, gemini, orch, lines };
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("happy path: audio flows both ways, frames back to phone are 640 bytes", async () => {
  const { phone, gemini, orch } = setup(5);
  phone.emitAudio();
  assert.equal(gemini.audioChunksReceived, 1);
  await sleep(40);
  assert.ok(phone.received.length > 0, "phone should receive AI frames");
  for (const { frame } of phone.received) assert.equal(frame.length, FRAME_BYTES);
  assert.equal(orch.state, "active");
  orch.end();
});

test("barge-in flushes queued AI audio", async () => {
  const { phone, gemini, orch } = setup(5);
  phone.emitAudio();
  await sleep(40);
  const before = phone.received.length;
  assert.ok(before > 0);
  gemini.simulateInterrupted();
  // After a flush, a further AI chunk in fallback-free flow is needed to
  // prove the queue was dropped: emit interrupted, then verify no stale
  // frames arrive without new audio.
  await sleep(20);
  assert.equal(phone.received.length, before);
  orch.end();
});

test("gemini error -> fallback state + event, AI audio stops flowing", async () => {
  const { phone, gemini, orch } = setup(5);
  let fallbackReason = "";
  orch.on("fallback", ({ reason }) => (fallbackReason = reason));
  gemini.simulateError(new Error("boom"));
  assert.equal(orch.state, "fallback");
  assert.match(fallbackReason, /boom/);
  const before = phone.received.length;
  gemini.emit("audio", Buffer.alloc(4800 * 2));
  assert.equal(phone.received.length, before, "no AI audio forwarded in fallback");
  orch.end();
});

test("transfer_to_human signal -> handoff state + event", () => {
  const { gemini, orch } = setup(5);
  let reason = "";
  orch.on("handoff", (p) => (reason = p.reason));
  gemini.simulateTransfer("price not in KB");
  assert.equal(orch.state, "handoff");
  assert.equal(reason, "price not in KB");
  orch.end();
});

test("invalid transition is rejected and state is unchanged", () => {
  const { orch } = setup(5);
  assert.equal(orch.state, "active");
  assert.equal(orch.transition("ringing"), false);
  assert.equal(orch.state, "active");
  orch.end();
  assert.equal(orch.transition("active"), false);
  assert.equal(orch.state, "ended");
});

test("turn latency >2500ms -> fallback; >2000ms logs an alert first", async () => {
  const phone = new FakePhone();
  const gemini = new FakeGeminiSession({ delayMs: 5 });
  const { logger, lines } = silentLogger();
  const orch = new CallOrchestrator({ phone, gemini, logger, callId: "slow" });
  orch.startRinging();
  orch.activate();
  gemini.emit("turnLatency", 2100);
  assert.equal(orch.state, "active", "2100ms breaches budget but must not fall back");
  assert.ok(lines.some((l) => l.includes('"level":"alert"') && l.includes("latency_breach")));
  let fellBack = false;
  orch.on("fallback", () => (fellBack = true));
  gemini.emit("turnLatency", 2600);
  assert.equal(orch.state, "fallback");
  assert.equal(fellBack, true);
  orch.end();
});

test("drill: gemini disconnect mid-call -> fallback", () => {
  const { gemini, orch } = setup(5);
  gemini.simulateDisconnect();
  assert.equal(orch.state, "fallback");
  orch.end();
});

test("drill: phone stream drops -> clean end, no listener leaks", async () => {
  const { phone, gemini, orch } = setup(5);
  phone.emitAudio();
  await sleep(20);
  phone.dropStream();
  assert.equal(orch.state, "ended");
  for (const ev of ["audio", "close"]) {
    assert.equal(phone.listenerCount(ev), 0, `phone listener leak on ${ev}`);
  }
  for (const ev of ["audio", "interrupted", "error", "close", "transfer", "turnLatency"]) {
    assert.equal(gemini.listenerCount(ev), 0, `gemini listener leak on ${ev}`);
  }
});

test("end() removes all listeners and is idempotent", () => {
  const { phone, gemini, orch } = setup(5);
  orch.end();
  orch.end();
  assert.equal(orch.state, "ended");
  assert.equal(phone.listenerCount("audio"), 0);
  assert.equal(gemini.listenerCount("audio"), 0);
});

test("watchdog: no first audio after speech end -> fallback (dead air drill)", async () => {
  const phone = new FakePhone();
  // Fake Gemini that will not answer for 60s: effectively a hung session.
  const gemini = new FakeGeminiSession({ delayMs: 60_000 });
  const { logger } = silentLogger();
  const orch = new CallOrchestrator({ phone, gemini, logger, callId: "watchdog-call", fallbackLatencyMs: 60 });
  orch.startRinging();
  orch.activate();
  let fallbackReason = "";
  orch.on("fallback", ({ reason }) => (fallbackReason = reason));
  phone.emitAudio();
  orch.markSpeechEnd();
  await sleep(150);
  assert.equal(orch.state, "fallback");
  assert.match(fallbackReason, /no first audio within 60ms/);
  orch.end();
});

test("watchdog: first audio before the deadline disarms it (no false fallback)", async () => {
  const phone = new FakePhone();
  const gemini = new FakeGeminiSession({ delayMs: 5 });
  const { logger } = silentLogger();
  const orch = new CallOrchestrator({ phone, gemini, logger, callId: "watchdog-ok", fallbackLatencyMs: 80 });
  orch.startRinging();
  orch.activate();
  phone.emitAudio();
  orch.markSpeechEnd();
  // Wait well past the 80ms deadline: had the watchdog not been disarmed
  // by the first audio at ~5ms, the call would be in fallback by now.
  await sleep(200);
  assert.equal(orch.state, "active");
  orch.end();
});
