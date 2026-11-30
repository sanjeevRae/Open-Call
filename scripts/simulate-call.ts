/**
 * Simulated call harness — no real phone, no Gemini key, no network.
 *
 * Runs CallOrchestrator + FakePhone + FakeGeminiSession for N turns.
 * Each turn: the fake caller "speaks" one frame, the fake Gemini
 * answers after ~600 ms with a 24 kHz tone, the bridge converts it,
 * and the fake phone records the frames it would play to the caller.
 * Per-turn first-audio latency is measured from the orchestrator's
 * LatencyTracker and checked against the 2000 ms budget.
 *
 * Usage: npm run simulate [-- --turns=20 --delay=600]
 * Exit code: 0 on PASS, 1 on FAIL.
 */

import { CallOrchestrator } from "../src/call/orchestrator";
import { FakePhone } from "../src/sim/fakePhone";
import { FakeGeminiSession } from "../src/sim/fakeGemini";
import { Logger } from "../src/log";

const BUDGET_MS = 2000;

function argValue(name: string, fallback: number): number {
  const hit = process.argv.find((a) => a.startsWith(`--${name}=`));
  if (!hit) return fallback;
  const v = Number.parseInt(hit.split("=")[1], 10);
  return Number.isFinite(v) && v > 0 ? v : fallback;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, timeoutMs: number): Promise<boolean> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (cond()) return true;
    await sleep(10);
  }
  return cond();
}

async function main(): Promise<void> {
  const turns = argValue("turns", 20);
  const delayMs = argValue("delay", 600);

  const phone = new FakePhone();
  const gemini = new FakeGeminiSession({ delayMs });
  // Keep the harness output clean: swallow orchestrator JSON logs.
  const quiet = new Logger(() => {});
  const orch = new CallOrchestrator({ phone, gemini, logger: quiet, callId: "sim-call" });
  orch.startRinging();
  orch.activate();

  console.log(`Simulated call: ${turns} turns, fake Gemini delay ~${delayMs} ms, budget ${BUDGET_MS} ms\n`);
  console.log("turn  latency_ms  frames_to_caller");
  console.log("----  ----------  ----------------");

  for (let turn = 1; turn <= turns; turn++) {
    const framesBefore = phone.received.length;
    const sentAt = Date.now();
    phone.emitAudio();
    orch.markSpeechEnd();
    const ok = await waitFor(() => phone.received.length > framesBefore, 5000);
    if (!ok) {
      console.log(`${String(turn).padEnd(4)}  TIMEOUT     -`);
      orch.end("simulate-timeout");
      process.exit(1);
    }
    const wallMs = phone.received[framesBefore].atMs - sentAt;
    const frames = phone.received.length - framesBefore;
    console.log(`${String(turn).padEnd(4)}  ${String(wallMs).padEnd(10)}  ${frames}`);
    await sleep(30); // gap between turns, like a real conversation pause
  }

  const stats = orch.getLatencyStats();
  const pass = stats.count === turns && stats.p95Ms <= BUDGET_MS && orch.state === "active";
  console.log("\nSummary");
  console.log(`  turns:  ${stats.count}`);
  console.log(`  median: ${Math.round(stats.medianMs)} ms`);
  console.log(`  p95:    ${Math.round(stats.p95Ms)} ms`);
  console.log(`  max:    ${Math.round(stats.maxMs)} ms`);
  console.log(`  budget: ${BUDGET_MS} ms -> ${pass ? "PASS" : "FAIL"}`);
  orch.end("simulate-complete");
  process.exit(pass ? 0 : 1);
}

main().catch((err) => {
  console.error("simulate failed:", err);
  process.exit(1);
});
