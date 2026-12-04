/**
 * HttpNepVoicePipeline — a LocalAiPipeline that talks HTTP to the
 * owner's NepVoice AI service (the self-hosted cascade from the
 * separate NepVoice project: Nepali ASR -> local LLM -> Nepali TTS).
 *
 * ONE base URL (NEPVOICE_URL) serves every stage; the contract the
 * service must expose is docs/NEPVOICE-INTEGRATION.md:
 *
 *   GET  {base}/health     -> { ok: true }
 *   POST {base}/transcribe — raw 16 kHz mono PCM s16le body -> { text }
 *   POST {base}/respond    — JSON { text, context? } -> { text }
 *   POST {base}/synthesize — JSON { text } -> raw 24 kHz mono PCM s16le
 *
 * Availability: isAvailable() is synchronous (per the LocalAiPipeline
 * interface), so it returns the last known health result. The cache
 * refreshes at most every 15 s — a stale cache triggers a background
 * refresh, and a failed check caches `false`. Call refreshHealth()
 * directly when a fresh answer is needed (tests, preflight).
 *
 * Errors: every stage failure (non-2xx, timeout, malformed body)
 * throws a NepVoiceError naming the stage. LocalAiUnavailableError
 * is NOT used here — that error means "not configured"; a configured
 * NepVoice service that is down is a real failure, and callers (the
 * cascade session) must be able to tell the difference.
 */

import type { LocalAiContext, LocalAiPipeline } from "./localAi";

export type NepVoiceStage = "health" | "transcribe" | "respond" | "synthesize";

/** Typed error for any NepVoice service failure; `stage` says where. */
export class NepVoiceError extends Error {
  readonly code = "NEPVOICE_ERROR" as const;
  readonly stage: NepVoiceStage;

  constructor(stage: NepVoiceStage, message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = "NepVoiceError";
    this.stage = stage;
  }
}

export function isNepVoiceError(err: unknown): err is NepVoiceError {
  return err instanceof NepVoiceError;
}

/** Minimal fetch surface used here; injectable for tests. */
export type FetchImpl = (url: string, init?: RequestInit) => Promise<Response>;

export interface HttpNepVoicePipelineOptions {
  /** Base URL of the NepVoice service, e.g. http://127.0.0.1:9100 */
  baseUrl: string;
  /** Per-request timeout in ms. Default 15000. */
  timeoutMs?: number;
  fetchImpl?: FetchImpl;
}

const HEALTH_CACHE_MS = 15_000;
const DEFAULT_TIMEOUT_MS = 15_000;

export interface NepVoiceProbeResult {
  /** True only when GET {base}/health answered 2xx with JSON { ok: true }. */
  ok: boolean;
  /** Wall-clock duration of the probe in ms. */
  probeMs: number;
  /** Short plain-language reason when `ok` is false. */
  detail?: string;
}

/**
 * One fresh health probe of a NepVoice base URL — the same rule the
 * pipeline's cached health check uses (2xx + JSON `ok === true`),
 * but uncached and timed. Used by the admin connect flow, which
 * must know the service is healthy RIGHT NOW (and how long the
 * probe took) before it saves the URL. Never throws: every failure
 * comes back as `{ ok: false, detail }`.
 */
export async function probeNepVoiceHealth(
  baseUrl: string,
  options: { timeoutMs?: number; fetchImpl?: FetchImpl } = {},
): Promise<NepVoiceProbeResult> {
  const fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
  const timeoutMs = options.timeoutMs ?? 5000;
  const url = `${baseUrl.replace(/\/+$/, "")}/health`;
  const startedAt = Date.now();
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  timer.unref?.();
  try {
    const res = await fetchImpl(url, { method: "GET", signal: controller.signal });
    const probeMs = Date.now() - startedAt;
    if (!res.ok) {
      return { ok: false, probeMs, detail: `the service answered HTTP ${res.status}` };
    }
    const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
    if (body?.ok !== true) {
      return { ok: false, probeMs, detail: "the health check did not return { ok: true }" };
    }
    return { ok: true, probeMs };
  } catch (err) {
    const probeMs = Date.now() - startedAt;
    if (controller.signal.aborted) {
      return { ok: false, probeMs, detail: `no answer within ${timeoutMs}ms (timed out)` };
    }
    return {
      ok: false,
      probeMs,
      detail: `could not connect (${err instanceof Error ? err.message : String(err)})`,
    };
  } finally {
    clearTimeout(timer);
  }
}

export class HttpNepVoicePipeline implements LocalAiPipeline {
  /** Base URL this pipeline talks to (no trailing slash). */
  readonly baseUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: FetchImpl;
  private healthOk = false;
  private healthCheckedAtMs = 0;
  private healthInFlight: Promise<boolean> | null = null;

  constructor(options: HttpNepVoicePipelineOptions) {
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
    this.fetchImpl = options.fetchImpl ?? ((url, init) => fetch(url, init));
    // Probe once at construction so isAvailable() has a real answer
    // shortly after startup; a failure simply caches `false`.
    void this.refreshHealth().catch(() => undefined);
  }

  /**
   * Last known health (synchronous, per the interface). A cache
   * older than 15 s kicks off a background refresh but still
   * returns the cached value immediately.
   */
  isAvailable(): boolean {
    if (Date.now() - this.healthCheckedAtMs >= HEALTH_CACHE_MS) {
      void this.refreshHealth().catch(() => undefined);
    }
    return this.healthOk;
  }

  /** Force a health check now; resolves to the fresh result. */
  async refreshHealth(): Promise<boolean> {
    if (this.healthInFlight) return this.healthInFlight;
    this.healthInFlight = (async () => {
      try {
        const res = await this.request("health", `${this.baseUrl}/health`, { method: "GET" });
        const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
        this.healthOk = body?.ok === true;
      } catch {
        this.healthOk = false;
      } finally {
        this.healthCheckedAtMs = Date.now();
        this.healthInFlight = null;
      }
      return this.healthOk;
    })();
    return this.healthInFlight;
  }

  /** Kriti stage: 16 kHz mono PCM -> transcript text. */
  async transcribe(pcm: Buffer, _ctx?: LocalAiContext): Promise<string> {
    const res = await this.request("transcribe", `${this.baseUrl}/transcribe`, {
      method: "POST",
      headers: { "content-type": "application/octet-stream" },
      body: Uint8Array.from(pcm),
    });
    const body = await this.jsonBody("transcribe", res);
    if (typeof body.text !== "string") {
      throw new NepVoiceError("transcribe", "NepVoice /transcribe returned no text field");
    }
    return body.text;
  }

  /** LLM stage: answer text for the caller's text, KB-grounded via ctx. */
  async respond(text: string, ctx?: LocalAiContext): Promise<string> {
    const context: { callId?: string; kbContext?: string } = {};
    if (ctx?.callId !== undefined) context.callId = ctx.callId;
    if (ctx?.kbContext !== undefined) context.kbContext = ctx.kbContext;
    const res = await this.request("respond", `${this.baseUrl}/respond`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text, context }),
    });
    const body = await this.jsonBody("respond", res);
    if (typeof body.text !== "string") {
      throw new NepVoiceError("respond", "NepVoice /respond returned no text field");
    }
    return body.text;
  }

  /** Swar stage: text -> 24 kHz mono PCM bytes. */
  async synthesize(text: string, _ctx?: LocalAiContext): Promise<Buffer> {
    const res = await this.request("synthesize", `${this.baseUrl}/synthesize`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text }),
    });
    const bytes = Buffer.from(await res.arrayBuffer());
    if (bytes.length === 0) {
      throw new NepVoiceError("synthesize", "NepVoice /synthesize returned empty audio");
    }
    return bytes;
  }

  private async jsonBody(stage: NepVoiceStage, res: Response): Promise<{ text?: unknown }> {
    try {
      return (await res.json()) as { text?: unknown };
    } catch (err) {
      throw new NepVoiceError(stage, `NepVoice /${stage} returned invalid JSON`, { cause: err });
    }
  }

  /**
   * One HTTP request with the per-request timeout applied via an
   * AbortController. Non-2xx, aborts (timeout) and network failures
   * all become NepVoiceError naming the stage.
   */
  private async request(stage: NepVoiceStage, url: string, init: RequestInit): Promise<Response> {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    try {
      const res = await this.fetchImpl(url, { ...init, signal: controller.signal });
      if (!res.ok) {
        throw new NepVoiceError(stage, `NepVoice /${stage} failed: HTTP ${res.status}`);
      }
      return res;
    } catch (err) {
      if (err instanceof NepVoiceError) throw err;
      if (controller.signal.aborted) {
        throw new NepVoiceError(stage, `NepVoice /${stage} timed out after ${this.timeoutMs}ms`, {
          cause: err,
        });
      }
      throw new NepVoiceError(
        stage,
        `NepVoice /${stage} request failed: ${err instanceof Error ? err.message : String(err)}`,
        { cause: err },
      );
    } finally {
      clearTimeout(timer);
    }
  }
}
