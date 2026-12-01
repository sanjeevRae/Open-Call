/**
 * ModelRouter — the "Intelligent AI Model Router" from the owner's
 * architecture diagram, implementing its fallback flowchart:
 *
 *   Gemini 3.8 Live available? ──yes──▶ start session on it
 *        │no
 *   Gemini 3.1 Flash Live Preview available? ──yes──▶ start session on it
 *        │no
 *   Gemini 2.5 Native Audio Preview available? ──yes──▶ start session on it
 *        │no
 *   Local AI available? ──yes──▶ start session on it
 *        │no
 *        ▼
 *   SAFE FALLBACK / human assistance (selectModel() returns null)
 *
 * Rules (from docs/PLAN.md + the original ChatGPT-thread design):
 * - One model per call. Selection is STICKY: getModelForCall(callId)
 *   pins the model for the call's lifetime. The router never switches
 *   models between ordinary sentences — re-selection happens only via
 *   an explicit failoverCall() after a failure.
 * - Health is driven by reportSuccess / reportFailure. A failure
 *   (429, 5xx, timeout, disconnect) marks the model unhealthy for a
 *   cooldown window; after the cooldown it becomes eligible again
 *   (health is re-probed by real traffic, not by a background job).
 * - Quota: an optional per-model session cap. A model at cap is
 *   skipped exactly like an unhealthy one.
 * - Async-only models (extended thinking, transcribe/translate) are
 *   NEVER selectable for a live call — see ASYNC_MODELS / isAsyncRole.
 *   They exist for post-call / background work only.
 * - The local pipeline candidate is selectable only when the owner
 *   has enabled it (config.localAiEnabled, wired from LOCAL_AI_ENABLED
 *   and src/ai/localAi.ts availability).
 */

export type FailureKind = "429" | "5xx" | "timeout" | "disconnect" | "other";
export type ModelHealth = "unknown" | "healthy" | "unhealthy";
export type LiveModelRole = "primary" | "backup1" | "backup2" | "local";

export interface LiveModelCandidate {
  id: string;
  role: LiveModelRole;
}

export interface AsyncModelInfo {
  id: string;
  /** What it is for — background work only, never a live call. */
  purpose: string;
}

/**
 * Live-call candidates, in fallback order.
 *
 * These are the Gemini Developer API (AI Studio) model IDs — the
 * surface this server actually calls. Vertex AI uses DIFFERENT IDs
 * for the same models; do not copy IDs from Vertex documentation
 * (that mix-up is what produced the original backup IDs here, and
 * the replicated-voice feature built from Vertex docs — see
 * docs/VOICE-PLAN.md and docs/REVIEWS.md Round 3).
 *
 * NOTE on the backups: both are preview models. An UNVERIFIED
 * report says the preview IDs were slated for retirement in
 * Nov 2026. That is fine by design: if a backup's connect fails,
 * reportFailure() marks it unhealthy and the router simply
 * continues down the chain to local / safe fallback. Do not promote
 * either backup above its slot without re-checking availability.
 */
export const LIVE_CANDIDATES: readonly LiveModelCandidate[] = [
  { id: "gemini-3.8-live", role: "primary" },
  { id: "gemini-3.1-flash-live-preview", role: "backup1" },
  { id: "gemini-2.5-flash-native-audio-preview-12-2025", role: "backup2" },
  { id: "local", role: "local" },
];

/** Background-only models from the diagram's multi-model pool. */
export const ASYNC_MODELS: readonly AsyncModelInfo[] = [
  {
    id: "gemini-3.8-extended-thinking",
    purpose: "Optional deeper reasoning for async tasks (summaries, analysis) — too slow for the live ≤2s path",
  },
  {
    id: "gemini-transcribe-translate",
    purpose: "Specialized post-call transcription / translation processing",
  },
];

/** True when a model id is async-only and must never carry a live call. */
export function isAsyncRole(modelId: string): boolean {
  return ASYNC_MODELS.some((m) => m.id === modelId);
}

export interface ModelStatus {
  id: string;
  role: LiveModelRole;
  health: ModelHealth;
  lastError: FailureKind | null;
  /** ISO timestamp of the last health update, or null if never updated. */
  checkedAt: string | null;
  sessionsUsed: number;
  quotaCap: number | null;
  /** Selectable for a new live call right now. */
  available: boolean;
  /** Why it is not available (null when available). */
  unavailableReason: string | null;
}

interface ModelState {
  health: ModelHealth;
  lastError: FailureKind | null;
  checkedAtMs: number | null;
  cooldownUntilMs: number;
  sessionsUsed: number;
}

export interface ModelRouterConfig {
  /** Master switch for the local open-source pipeline candidate. Default false. */
  localAiEnabled?: boolean;
  /** How long a failed model stays unhealthy. Default 60_000 ms. */
  cooldownMs?: number;
  /** Optional per-model session caps, keyed by model id. */
  quotaCaps?: Record<string, number>;
  /** Injectable clock (tests). Default Date.now. */
  now?: () => number;
}

interface CallPin {
  modelId: string;
  tried: Set<string>;
}

export class ModelRouter {
  private readonly states = new Map<string, ModelState>();
  private readonly pins = new Map<string, CallPin>();
  private readonly localAiEnabled: boolean;
  private readonly cooldownMs: number;
  private readonly quotaCaps: Record<string, number>;
  private readonly now: () => number;

  constructor(config: ModelRouterConfig = {}) {
    this.localAiEnabled = config.localAiEnabled ?? false;
    this.cooldownMs = config.cooldownMs ?? 60_000;
    this.quotaCaps = config.quotaCaps ?? {};
    this.now = config.now ?? (() => Date.now());
    for (const candidate of LIVE_CANDIDATES) {
      this.states.set(candidate.id, {
        health: "unknown",
        lastError: null,
        checkedAtMs: null,
        cooldownUntilMs: 0,
        sessionsUsed: 0,
      });
    }
  }

  private stateFor(modelId: string): ModelState {
    const state = this.states.get(modelId);
    if (!state) throw new Error(`Unknown live model: ${modelId}`);
    return state;
  }

  private unavailableReason(candidate: LiveModelCandidate): string | null {
    const state = this.stateFor(candidate.id);
    if (candidate.role === "local" && !this.localAiEnabled) {
      return "local AI not enabled";
    }
    if (state.health === "unhealthy") {
      if (this.now() < state.cooldownUntilMs) return `unhealthy (${state.lastError ?? "error"}), cooling down`;
      // Cooldown expired: the model is eligible again. Health stays
      // recorded as-is until the next success/failure report, but it
      // no longer blocks selection.
    }
    const cap = this.quotaCaps[candidate.id];
    if (cap !== undefined && state.sessionsUsed >= cap) return "quota cap reached";
    return null;
  }

  /** True when the model can take a new live call right now. */
  isAvailable(modelId: string): boolean {
    const candidate = LIVE_CANDIDATES.find((c) => c.id === modelId);
    if (!candidate) return false;
    return this.unavailableReason(candidate) === null;
  }

  /**
   * Pick the first available live model in fallback order and count
   * one session against its quota. Returns null when nothing is
   * available — the caller MUST then safe-fallback (polite message +
   * human assistance), never invent a model.
   */
  selectModel(): string | null {
    return this.selectExcluding(new Set());
  }

  private selectExcluding(tried: Set<string>): string | null {
    for (const candidate of LIVE_CANDIDATES) {
      if (tried.has(candidate.id)) continue;
      if (this.unavailableReason(candidate) !== null) continue;
      this.stateFor(candidate.id).sessionsUsed += 1;
      return candidate.id;
    }
    return null;
  }

  /**
   * Sticky per-call selection: the first call pins a model for this
   * callId; later calls return the same model until failoverCall()
   * or endCall(). Returns null when nothing is available.
   */
  getModelForCall(callId: string): string | null {
    const pin = this.pins.get(callId);
    if (pin) return pin.modelId;
    const modelId = this.selectModel();
    if (modelId === null) return null;
    this.pins.set(callId, { modelId, tried: new Set([modelId]) });
    return modelId;
  }

  /** The model currently pinned to a call, or null. */
  pinnedModel(callId: string): string | null {
    return this.pins.get(callId)?.modelId ?? null;
  }

  /**
   * Explicit failover: record the failure on the call's current
   * model and advance to the next candidate not yet tried on this
   * call. Returns the new model id, or null when the pool is
   * exhausted (caller safe-fallbacks / hands off to a human).
   */
  failoverCall(callId: string, kind: FailureKind): string | null {
    const pin = this.pins.get(callId);
    if (!pin) return this.getModelForCall(callId);
    this.reportFailure(pin.modelId, kind);
    const next = this.selectExcluding(pin.tried);
    if (next === null) {
      this.pins.delete(callId);
      return null;
    }
    pin.modelId = next;
    pin.tried.add(next);
    return next;
  }

  /** Release a call's pin (call ended). Quota usage is NOT refunded. */
  endCall(callId: string): void {
    this.pins.delete(callId);
  }

  /** Mark a model healthy (a session succeeded / health check passed). */
  reportSuccess(modelId: string): void {
    const state = this.stateFor(modelId);
    state.health = "healthy";
    state.lastError = null;
    state.checkedAtMs = this.now();
    state.cooldownUntilMs = 0;
  }

  /** Mark a model unhealthy and start its cooldown window. */
  reportFailure(modelId: string, kind: FailureKind): void {
    const state = this.stateFor(modelId);
    state.health = "unhealthy";
    state.lastError = kind;
    state.checkedAtMs = this.now();
    state.cooldownUntilMs = this.now() + this.cooldownMs;
  }

  /** Status snapshot for the admin dashboard / health monitor. */
  getStatus(): ModelStatus[] {
    return LIVE_CANDIDATES.map((candidate) => {
      const state = this.stateFor(candidate.id);
      const reason = this.unavailableReason(candidate);
      return {
        id: candidate.id,
        role: candidate.role,
        health: state.health,
        lastError: state.lastError,
        checkedAt: state.checkedAtMs === null ? null : new Date(state.checkedAtMs).toISOString(),
        sessionsUsed: state.sessionsUsed,
        quotaCap: this.quotaCaps[candidate.id] ?? null,
        available: reason === null,
        unavailableReason: reason,
      };
    });
  }

  /** Async-only pool, for the dashboard. Never live-call selectable. */
  getAsyncModels(): AsyncModelInfo[] {
    return [...ASYNC_MODELS];
  }
}
