/**
 * FakeGeminiSession — production-side simulator of a Gemini Live
 * session. Implements the orchestrator's GeminiSide interface.
 *
 * Behaviour: the first caller-audio chunk of a turn starts a timer;
 * after delayMs it emits a 'turnLatency' event (the simulated
 * first-audio latency) followed by a fixed 24 kHz PCM tone chunk —
 * exactly the shape the real session produces, with no API key and
 * no network. Used by scripts/simulate-call.ts and the test suite.
 *
 * Events: 'audio' (Buffer, 24 kHz PCM), 'interrupted', 'error',
 *         'transfer' (reason), 'turnLatency' (ms), 'close'.
 */

import { EventEmitter } from "node:events";

export interface FakeGeminiOptions {
  /** Simulated first-audio latency per turn. Default 600 ms. */
  delayMs?: number;
  /** Samples per emitted tone chunk at 24 kHz. Default 4800 (200 ms). */
  chunkSamples?: number;
}

export class FakeGeminiSession extends EventEmitter {
  private readonly delayMs: number;
  private readonly chunkSamples: number;
  private timer: NodeJS.Timeout | null = null;
  private turnStartedAtMs: number | null = null;
  closed = false;
  audioChunksReceived = 0;

  constructor(options: FakeGeminiOptions = {}) {
    super();
    this.delayMs = options.delayMs ?? 600;
    this.chunkSamples = options.chunkSamples ?? 4800;
  }

  markSpeechEnd(): void {
    // The fake treats the first audio chunk as the turn boundary;
    // nothing extra is needed here.
  }

  sendAudio(_pcm16k: Buffer): void {
    if (this.closed) throw new Error("FakeGeminiSession is closed");
    this.audioChunksReceived += 1;
    if (this.timer !== null || this.turnStartedAtMs !== null) return; // turn already in flight
    this.turnStartedAtMs = Date.now();
    this.timer = setTimeout(() => {
      this.timer = null;
      const started = this.turnStartedAtMs ?? Date.now();
      this.turnStartedAtMs = null;
      const latencyMs = Date.now() - started;
      this.emit("turnLatency", latencyMs);
      this.emit("audio", toneChunk24k(this.chunkSamples));
    }, this.delayMs);
  }

  /** Test/drill helpers ------------------------------------------------- */
  simulateInterrupted(): void {
    this.emit("interrupted");
  }
  simulateError(err: Error = new Error("fake gemini failure")): void {
    this.emit("error", err);
  }
  simulateTransfer(reason = "not in knowledge base"): void {
    this.emit("transfer", reason);
  }
  /** Simulate the Gemini connection dropping mid-call. */
  simulateDisconnect(): void {
    this.emit("close");
  }

  close(): void {
    this.closed = true;
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.turnStartedAtMs = null;
  }
}

export function toneChunk24k(samples: number, freqHz = 660): Buffer {
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * freqHz * i) / 24000)), i * 2);
  }
  return buf;
}
