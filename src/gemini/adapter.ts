/**
 * GeminiSessionAdapter — thin adapter between GeminiLiveSession and
 * the orchestrator's GeminiSide interface.
 *
 * Why it exists: GeminiLiveSession is callback-based (options
 * onAudio/onInterrupted/onError/onTransferRequest) and is constructed
 * with those callbacks, while the orchestrator wires event-based
 * sides. This adapter owns the session, forwards every callback to
 * an EventEmitter surface, and turns the session's LatencyTracker
 * into 'turnLatency' events on turn completion.
 *
 * Events: 'audio' (Buffer, 24 kHz PCM), 'interrupted', 'error',
 *         'transfer' (reason), 'turnLatency' (ms), 'close'.
 */

import { EventEmitter } from "node:events";
import { GeminiLiveSession, type GeminiLiveSessionOptions } from "./liveSession";

export class GeminiSessionAdapter extends EventEmitter {
  readonly session: GeminiLiveSession;

  constructor(sessionOptions: GeminiLiveSessionOptions) {
    super();
    this.session = new GeminiLiveSession({
      ...sessionOptions,
      onAudio: (pcm24k) => this.emit("audio", pcm24k),
      onInterrupted: () => this.emit("interrupted"),
      onError: (err) => this.emit("error", err),
      onTransferRequest: (reason) => this.emit("transfer", reason),
      onTurnComplete: () => {
        const last = this.session.latencyTracker.lastLatencyMs;
        if (last !== null) this.emit("turnLatency", last);
        this.emit("turnComplete");
      },
      onClose: () => this.emit("close"),
    });
  }

  connect(resumptionHandle?: string): void {
    this.session.connect(resumptionHandle);
  }

  /** The wrapped session's current resumption handle, or null. */
  getResumptionHandle(): string | null {
    return this.session.getResumptionHandle();
  }

  markSpeechEnd(nowMs?: number): void {
    this.session.markSpeechEnd(nowMs);
  }

  sendAudio(pcm16k: Buffer): void {
    this.session.sendAudio(pcm16k);
  }

  close(): void {
    this.session.close();
  }
}
