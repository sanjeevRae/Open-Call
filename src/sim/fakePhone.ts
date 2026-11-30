/**
 * FakePhone — production-side simulator of the phone/OpenLine side.
 *
 * Emits scripted 16 kHz PCM frames (what a caller sounds like) and
 * records every frame the agent sends back, with timestamps, so the
 * latency harness can measure first-audio delay with no real phone,
 * no SIM, and no API key. Implements the orchestrator's PhoneSide.
 *
 * Events: 'audio' (Buffer, 16 kHz PCM), 'close' (stream dropped).
 */

import { EventEmitter } from "node:events";
import { FRAME_BYTES } from "../audio/audioBridge";

export interface ReceivedFrame {
  frame: Buffer;
  atMs: number;
}

export class FakePhone extends EventEmitter {
  readonly received: ReceivedFrame[] = [];
  closed = false;

  /** Agent -> phone: record the frame the caller would hear. */
  send(frame: Buffer): void {
    this.received.push({ frame: Buffer.from(frame), atMs: Date.now() });
  }

  /** Caller -> agent: emit one 16 kHz PCM frame (default: 20 ms of a 440 Hz tone). */
  emitAudio(frame?: Buffer): void {
    this.emit("audio", frame ?? toneFrame16k());
  }

  /** Emit `count` caller frames back to back (a short utterance). */
  emitScript(count: number): void {
    for (let i = 0; i < count; i++) this.emitAudio();
  }

  /** Simulate the media stream dropping mid-call. */
  dropStream(): void {
    this.emit("close");
  }

  close(): void {
    this.closed = true;
  }
}

export function toneFrame16k(freqHz = 440, samples = FRAME_BYTES / 2): Buffer {
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * freqHz * i) / 16000)), i * 2);
  }
  return buf;
}
