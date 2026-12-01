/**
 * RoutedGeminiSession — a GeminiSide (see src/call/orchestrator.ts)
 * that sits in front of a ModelRouter and survives model-level
 * failures mid-call.
 *
 * The owner asked for this explicitly: a live call runs on ONE Gemini
 * API key (a free AI Studio key works for testing; the same key
 * serves every routed model), and when the current model hits a
 * quota / rate limit (HTTP 429 / RESOURCE_EXHAUSTED) or drops
 * unexpectedly, the call automatically switches to the next model in
 * the router chain:
 *
 *   gemini-3.8-live -> gemini-3.1-flash-live-preview
 *     -> gemini-2.5-flash-native-audio-preview-12-2025
 *     -> local -> SAFE FALLBACK
 *
 * ("local" is not a Gemini session — if the router ever selects it,
 * this class skips past it; a live local pipeline is a different
 * GeminiSide implementation, see src/ai/localAi.ts.)
 *
 * Resumption-handle rule: a session-resumption handle belongs to
 * ONE model only. Same-model reconnects (the GoAway path inside
 * GeminiLiveSession) reuse the handle; a CROSS-MODEL switch always
 * connects the new session fresh, with NO handle. Server-side state
 * (customer profile, knowledge base) persists across the switch —
 * the conversation's audio context does not, and must not be
 * pretended to.
 *
 * Switching rules:
 * - Only quota/rate-limit errors and unexpected disconnects switch.
 *   Any other inner error is forwarded as 'error' untouched — the
 *   orchestrator decides what to do with it.
 * - The router owns health: failoverCall() records the failure on
 *   the old model (cooldown + quota accounting) and advances the
 *   call's pin. Successful turns reportSuccess() the current model.
 * - Switches per call are capped (default 3). When the pool is
 *   exhausted or the cap is hit, ONE terminal 'error' is emitted
 *   ("all models unavailable") and the orchestrator falls back
 *   safely — never a retry loop.
 * - Audio frames sent while no inner session is connected (before
 *   start, during a switch gap, after close) are dropped, never
 *   thrown: a missing frame must not crash a call.
 *
 * Events (same surface as GeminiSessionAdapter, plus one):
 *   'audio' (Buffer, 24 kHz PCM), 'interrupted', 'error',
 *   'transfer' (reason), 'turnLatency' (ms), 'turnComplete',
 *   'modelSwitch' ({ from, to, kind }), 'close'.
 */

import { EventEmitter } from "node:events";
import { ModelRouter, type FailureKind } from "../ai/modelRouter";
import { Logger, logger as defaultLogger } from "../log";
import { GeminiSessionAdapter } from "./adapter";
import type { GeminiLiveSessionOptions } from "./liveSession";

/**
 * Session options handed to every inner adapter, minus the model
 * (the router picks it) and minus the callbacks the adapter owns.
 */
export type GeminiSessionBaseOptions = Omit<
  GeminiLiveSessionOptions,
  | "model"
  | "onAudio"
  | "onInterrupted"
  | "onError"
  | "onTransferRequest"
  | "onTurnComplete"
  | "onClose"
>;

/** The inner per-model session surface this class drives. */
export interface InnerGeminiAdapter extends EventEmitter {
  connect(resumptionHandle?: string): void;
  sendAudio(pcm16k: Buffer): void;
  markSpeechEnd(nowMs?: number): void;
  close(): void;
  /** Previous session's resumption handle, when the session exposes one. */
  getResumptionHandle?: () => string | null;
}

export type InnerAdapterFactory = (model: string) => InnerGeminiAdapter;

export interface RoutedGeminiSessionOptions {
  router: ModelRouter;
  callId: string;
  sessionOptions: GeminiSessionBaseOptions;
  /** Injectable for tests. Default: a real GeminiSessionAdapter per model. */
  createAdapter?: InnerAdapterFactory;
  /** Max mid-call model switches before giving up. Default 3. */
  maxSwitchesPerCall?: number;
  logger?: Logger;
}

export interface ModelSwitchEvent {
  from: string;
  to: string;
  kind: FailureKind;
}

const QUOTA_MESSAGE = /429|RESOURCE_EXHAUSTED|quota|rate.?limit/i;

/** True when an error looks like a Gemini quota / rate-limit failure. */
export function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { message?: unknown; status?: unknown; code?: unknown; statusCode?: unknown };
  for (const raw of [e.status, e.code, e.statusCode]) {
    if (raw === 429 || raw === "429") return true;
  }
  return typeof e.message === "string" && QUOTA_MESSAGE.test(e.message);
}

type Binding = { event: string; handler: (...args: any[]) => void };

export class RoutedGeminiSession extends EventEmitter {
  private readonly router: ModelRouter;
  private readonly callId: string;
  private readonly sessionOptions: GeminiSessionBaseOptions;
  private readonly createAdapter: InnerAdapterFactory;
  private readonly maxSwitches: number;
  private readonly log: Logger;

  private inner: InnerGeminiAdapter | null = null;
  private bindings: Binding[] = [];
  private currentModel: string | null = null;
  private switchesUsed = 0;
  private started = false;
  private closed = false;
  private terminal = false;

  constructor(options: RoutedGeminiSessionOptions) {
    super();
    this.router = options.router;
    this.callId = options.callId;
    this.sessionOptions = options.sessionOptions;
    this.createAdapter =
      options.createAdapter ??
      ((model) =>
        new GeminiSessionAdapter({ ...this.sessionOptions, model }) as unknown as InnerGeminiAdapter);
    this.maxSwitches = options.maxSwitchesPerCall ?? 3;
    this.log = options.logger ?? defaultLogger;
  }

  /** The model currently carrying the call, or null before start / after exhaustion. */
  get model(): string | null {
    return this.currentModel;
  }

  get switches(): number {
    return this.switchesUsed;
  }

  /**
   * Ask the router for this call's model and connect an inner
   * session on it. Idempotent; a no-op after close().
   */
  start(resumptionHandle?: string): void {
    if (this.started || this.closed) return;
    this.started = true;
    const model = this.nextUsableModel(null);
    if (model === null) {
      // No listener can be attached yet in the common construct ->
      // start -> listen flow, so defer the terminal error one tick.
      const err = this.allUnavailableError("no model available at call start");
      this.terminal = true;
      queueMicrotask(() => {
        if (!this.closed) this.emit("error", err);
      });
      return;
    }
    this.attach(model, resumptionHandle);
  }

  /** GeminiSide: forward caller audio to the current inner session; drop when none is live. */
  sendAudio(pcm16k: Buffer): void {
    if (this.closed || !this.inner) return;
    try {
      this.inner.sendAudio(pcm16k);
    } catch {
      // Inner socket not open yet (switch gap / connect race): the
      // frame is dropped by design, never thrown into the call path.
    }
  }

  markSpeechEnd(nowMs?: number): void {
    if (this.closed || !this.inner) return;
    try {
      this.inner.markSpeechEnd(nowMs);
    } catch {
      /* session already gone; the error/close path will handle it */
    }
  }

  /** Idempotent teardown: inner session closed, router pin released. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.teardownInner();
    this.router.endCall(this.callId);
  }

  // -- internals ------------------------------------------------------

  /**
   * Get a Gemini-servable model from the router. `first` is the
   * result of getModelForCall (initial selection) or failoverCall
   * (switch). The router's "local" candidate is not a Gemini
   * session, so it is failed over past (recorded as 'other').
   */
  private nextUsableModel(first: string | null): string | null {
    let model = first ?? this.router.getModelForCall(this.callId);
    while (model === "local") {
      this.log.warn("routed_local_skipped", { callId: this.callId });
      model = this.router.failoverCall(this.callId, "other");
    }
    return model;
  }

  private attach(model: string, resumptionHandle?: string): void {
    const adapter = this.createAdapter(model);
    this.inner = adapter;
    this.currentModel = model;

    const bind = (event: string, handler: (...args: any[]) => void) => {
      adapter.on(event, handler);
      this.bindings.push({ event, handler });
    };

    bind("audio", (pcm24k: Buffer) => {
      if (adapter === this.inner) this.emit("audio", pcm24k);
    });
    bind("interrupted", () => {
      if (adapter === this.inner) this.emit("interrupted");
    });
    bind("transfer", (reason: string) => {
      if (adapter === this.inner) this.emit("transfer", reason);
    });
    bind("turnLatency", (latencyMs: number) => {
      if (adapter !== this.inner) return;
      if (this.currentModel) this.router.reportSuccess(this.currentModel);
      this.emit("turnLatency", latencyMs);
    });
    bind("turnComplete", () => {
      if (adapter !== this.inner) return;
      if (this.currentModel) this.router.reportSuccess(this.currentModel);
      this.emit("turnComplete");
    });
    bind("error", (err: Error) => {
      if (adapter !== this.inner || this.closed || this.terminal) return;
      if (isQuotaError(err)) {
        this.handleSwitchable("429", err);
      } else {
        // Not a model-availability problem: forward untouched, the
        // orchestrator owns the fallback decision.
        this.emit("error", err);
      }
    });
    bind("close", () => {
      if (adapter !== this.inner || this.closed || this.terminal) return;
      // The inner session dropped while the call is live.
      this.handleSwitchable("disconnect", new Error("Gemini session closed unexpectedly"));
    });

    this.log.info("routed_session_connected", { callId: this.callId, model });
    adapter.connect(resumptionHandle);
  }

  private handleSwitchable(kind: FailureKind, cause: Error): void {
    const from = this.currentModel;
    if (from === null) return;

    if (this.switchesUsed >= this.maxSwitches) {
      // Cap hit: still record the failure so the router's health is
      // honest, then give up on this call — no loop.
      this.router.reportFailure(from, kind);
      this.log.error("routed_switch_cap", { callId: this.callId, model: from, kind });
      this.exhaust(cause);
      return;
    }

    const next = this.nextUsableModel(this.router.failoverCall(this.callId, kind));
    this.teardownInner();
    if (next === null) {
      this.log.error("routed_models_exhausted", { callId: this.callId, model: from, kind });
      this.exhaust(cause);
      return;
    }
    this.switchesUsed += 1;
    this.log.warn("routed_model_switch", { callId: this.callId, from, to: next, kind });
    this.emit("modelSwitch", { from, to: next, kind } satisfies ModelSwitchEvent);
    // Fresh session on the new model: the old model's resumption
    // handle is deliberately NOT carried across (handles are
    // same-model only — see the header comment).
    this.attach(next);
  }

  private exhaust(cause: Error): void {
    this.terminal = true;
    this.teardownInner();
    this.emit("error", this.allUnavailableError(cause.message));
  }

  private allUnavailableError(detail: string): Error {
    return new Error(
      `All Gemini models unavailable for call ${this.callId} — safe fallback required. Last failure: ${detail}`,
    );
  }

  private teardownInner(): void {
    const adapter = this.inner;
    this.inner = null;
    this.currentModel = null;
    if (!adapter) return;
    for (const { event, handler } of this.bindings) {
      adapter.removeListener(event, handler);
    }
    this.bindings = [];
    try {
      adapter.close();
    } catch {
      /* already closed */
    }
  }
}

/**
 * Convenience factory: construct a RoutedGeminiSession and start it
 * on the router's current pick for the call. This is the
 * construction the server uses for a live call's Gemini side.
 */
export function createRoutedGeminiSide(options: RoutedGeminiSessionOptions): RoutedGeminiSession {
  const side = new RoutedGeminiSession(options);
  side.start();
  return side;
}
