/**
 * CallOrchestrator — wires ONE call together:
 *
 *   phone audio (16k) -> GeminiSide.sendAudio
 *   Gemini audio (24k) -> AudioBridge -> 640-byte frames -> phone.send
 *   Gemini 'interrupted' -> AudioBridge.flush() (barge-in)
 *   Gemini error / disconnect, or a turn latency > 2500 ms
 *        -> state 'fallback', emit 'fallback', stop forwarding AI audio
 *   Gemini 'transfer' -> state 'handoff', emit 'handoff'
 *   phone stream 'close' -> end() (clean teardown, no listener leaks)
 *
 * Latency thresholds are deliberately distinct:
 *   > 2000 ms = budget breach -> 'alert' log event (LatencyTracker)
 *   > 2500 ms = unacceptable   -> fallback
 *
 * State machine: idle -> ringing -> active -> (fallback | handoff) -> ended
 * (fallback/handoff can also be reached from ringing; ended from any
 * state via end()). Invalid transitions are logged and ignored —
 * they never throw and never corrupt the current state.
 *
 * Interfaces are structural: the real sides are OpenLineStream
 * (phone) and GeminiSessionAdapter (Gemini); the test/sim sides are
 * FakePhone and FakeGeminiSession. NOTE on the bridge: the actual
 * AudioBridge API is push(chunk) + drain(), not an event emitter —
 * the orchestrator drains it synchronously after each push.
 */

import { EventEmitter } from "node:events";
import { AudioBridge } from "../audio/audioBridge";
import { LatencyTracker, DEFAULT_BUDGET_MS } from "../latency/tracker";
import { Logger, logger as defaultLogger } from "../log";

export interface PhoneSide {
  on(event: string, listener: (...args: any[]) => void): unknown;
  removeListener?: (event: string, listener: (...args: any[]) => void) => unknown;
  /** Send one 16 kHz PCM frame to the caller. */
  send(frame: Buffer): void;
  close?: () => void;
}

export interface GeminiSide {
  on(event: string, listener: (...args: any[]) => void): unknown;
  removeListener?: (event: string, listener: (...args: any[]) => void) => unknown;
  /** Stream one chunk of 16 kHz PCM caller audio. */
  sendAudio(pcm16k: Buffer): void;
  markSpeechEnd?: () => void;
  close?: () => void;
}

export type CallState = "idle" | "ringing" | "active" | "fallback" | "handoff" | "ended";

const TRANSITIONS: Record<CallState, CallState[]> = {
  idle: ["ringing", "active", "ended"],
  ringing: ["active", "fallback", "handoff", "ended"],
  active: ["fallback", "handoff", "ended"],
  fallback: ["handoff", "ended"],
  handoff: ["ended"],
  ended: [],
};

export interface CallOrchestratorOptions {
  phone: PhoneSide;
  gemini: GeminiSide;
  bridge?: AudioBridge;
  tracker?: LatencyTracker;
  logger?: Logger;
  callId?: string;
  /** Budget breach threshold for the 'alert' log event. Default 2000. */
  budgetMs?: number;
  /** Latency at which the call falls back. Default 2500. */
  fallbackLatencyMs?: number;
}

type Binding = {
  target: PhoneSide | GeminiSide;
  event: string;
  handler: (...args: any[]) => void;
};

export class CallOrchestrator extends EventEmitter {
  private readonly phone: PhoneSide;
  private readonly gemini: GeminiSide;
  private readonly bridge: AudioBridge;
  private readonly tracker: LatencyTracker;
  private readonly log: Logger;
  private readonly callId?: string;
  private readonly budgetMs: number;
  private readonly fallbackLatencyMs: number;
  private readonly bindings: Binding[] = [];
  private currentState: CallState = "idle";
  private ended = false;
  private speechEndWatchdog: NodeJS.Timeout | null = null;

  constructor(options: CallOrchestratorOptions) {
    super();
    this.phone = options.phone;
    this.gemini = options.gemini;
    this.bridge = options.bridge ?? new AudioBridge();
    this.tracker = options.tracker ?? new LatencyTracker(options.budgetMs ?? DEFAULT_BUDGET_MS);
    this.log = options.logger ?? defaultLogger;
    this.callId = options.callId;
    this.budgetMs = options.budgetMs ?? DEFAULT_BUDGET_MS;
    this.fallbackLatencyMs = options.fallbackLatencyMs ?? 2500;
    this.wire();
  }

  get state(): CallState {
    return this.currentState;
  }

  get latencyTracker(): LatencyTracker {
    return this.tracker;
  }

  getLatencyStats() {
    return this.tracker.getStats();
  }

  /** Attempt a state transition. Returns false (and logs) when invalid. */
  transition(to: CallState): boolean {
    if (this.currentState === to) return true;
    if (!TRANSITIONS[this.currentState].includes(to)) {
      this.log.warn("invalid_transition", {
        callId: this.callId,
        from: this.currentState,
        to,
      });
      return false;
    }
    const from = this.currentState;
    this.currentState = to;
    this.log.info("state_change", { callId: this.callId, from, to });
    this.emit("state", to, from);
    return true;
  }

  /**
   * Signal that the caller finished speaking (from the phone-side
   * VAD / OpenLine stream). Delegates to the Gemini session and arms
   * the dead-air watchdog: if no first AI audio arrives within
   * fallbackLatencyMs of speech end, the call falls back instead of
   * sitting in silence. (Watchdog design from the Gemini round-2
   * review, adapted: it arms on speech END, not on the first audio
   * frame, so a caller speaking longer than the threshold can never
   * false-trigger it.)
   */
  markSpeechEnd(): void {
    try {
      this.gemini.markSpeechEnd?.();
    } catch {
      /* session already gone; the watchdog/error path will handle it */
    }
    if (this.currentState !== "active" && this.currentState !== "ringing") return;
    this.clearWatchdog();
    this.speechEndWatchdog = setTimeout(() => {
      this.speechEndWatchdog = null;
      this.enterFallback(`no first audio within ${this.fallbackLatencyMs}ms after speech end`);
    }, this.fallbackLatencyMs);
    this.speechEndWatchdog.unref?.();
  }

  private clearWatchdog(): void {
    if (this.speechEndWatchdog !== null) {
      clearTimeout(this.speechEndWatchdog);
      this.speechEndWatchdog = null;
    }
  }

  startRinging(): boolean {
    return this.transition("ringing");
  }

  activate(): boolean {
    return this.transition("active");
  }

  private bind(target: Binding["target"], event: string, handler: Binding["handler"]): void {
    target.on(event, handler);
    this.bindings.push({ target, event, handler });
  }

  private wire(): void {
    // Caller audio -> Gemini (only while the call is live and healthy).
    this.bind(this.phone, "audio", (frame: Buffer) => {
      if (this.currentState !== "active" && this.currentState !== "ringing") return;
      try {
        this.gemini.sendAudio(frame);
      } catch (err) {
        this.enterFallback(`gemini send failed: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    // Phone stream dropped -> end cleanly.
    this.bind(this.phone, "close", () => {
      this.log.warn("phone_stream_closed", { callId: this.callId });
      this.end("phone-stream-closed");
    });

    // AI audio -> bridge -> phone. In fallback/handoff/ended the AI
    // audio is NOT forwarded (a human / fallback prompt takes over).
    this.bind(this.gemini, "audio", (pcm24k: Buffer) => {
      this.clearWatchdog();
      if (this.currentState !== "active") return;
      this.bridge.push(pcm24k);
      for (const frame of this.bridge.drain()) {
        this.phone.send(frame);
      }
    });

    // Barge-in: drop every queued AI frame immediately.
    this.bind(this.gemini, "interrupted", () => {
      this.clearWatchdog();
      this.bridge.flush();
      this.log.info("barge_in_flush", { callId: this.callId });
    });

    this.bind(this.gemini, "error", (err: Error) => {
      this.enterFallback(`gemini error: ${err?.message ?? String(err)}`);
    });

    // Gemini connection dropped mid-call -> fallback, not a crash.
    this.bind(this.gemini, "close", () => {
      if (this.currentState === "active" || this.currentState === "ringing") {
        this.enterFallback("gemini disconnected");
      }
    });

    this.bind(this.gemini, "transfer", (reason: string) => {
      if (this.transition("handoff")) {
        this.bridge.flush();
        this.log.info("handoff", { callId: this.callId, reason });
        this.emit("handoff", { reason });
      }
    });

    this.bind(this.gemini, "turnLatency", (latencyMs: number) => {
      this.clearWatchdog();
      this.tracker.recordLatency(latencyMs);
      if (this.tracker.isBreach(latencyMs, this.budgetMs)) {
        this.log.alert("latency_breach", { callId: this.callId, latencyMs, budgetMs: this.budgetMs });
        this.emit("latencyBreach", { latencyMs });
      }
      if (latencyMs > this.fallbackLatencyMs) {
        this.enterFallback(`turn latency ${latencyMs}ms > ${this.fallbackLatencyMs}ms`);
      }
    });
  }

  private enterFallback(reason: string): void {
    this.clearWatchdog();
    if (this.currentState === "fallback" || this.currentState === "ended" || this.currentState === "handoff") {
      return;
    }
    if (!this.transition("fallback")) return;
    this.bridge.flush();
    this.log.error("fallback", { callId: this.callId, reason });
    this.emit("fallback", { reason });
  }

  /** Tear down: remove every listener we added, close both sides. Idempotent. */
  end(reason = "ended"): void {
    if (this.ended) return;
    this.ended = true;
    this.clearWatchdog();
    this.transition("ended");
    for (const { target, event, handler } of this.bindings) {
      target.removeListener?.(event, handler);
    }
    this.bindings.length = 0;
    try {
      this.gemini.close?.();
    } catch {
      /* already closed */
    }
    try {
      this.phone.close?.();
    } catch {
      /* already closed */
    }
    this.log.info("call_ended", { callId: this.callId, reason });
    this.emit("ended", { reason });
  }
}
