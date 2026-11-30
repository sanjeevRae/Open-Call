/**
 * Local open-source AI pipeline — INTEGRATION POINT.
 *
 * The owner's architecture diagram includes a fully local pipeline
 * as the last-resort live path and for Nepali-language handling:
 *
 *   Kriti Telephony (Nepali ASR) -> Qwen (local LLM) -> Swar (Nepali TTS)
 *
 * Those models are NOT part of this repo and are not running today.
 * This module defines the interface a deployment must provide, plus
 * an honest "unavailable" implementation used until the owner wires
 * real model servers (KRITI_URL / QWEN_URL / SWAR_URL in .env, and
 * LOCAL_AI_ENABLED=true). While unavailable, ModelRouter treats the
 * `local` candidate as not selectable (config.localAiEnabled=false),
 * so the system safe-fallbacks instead of pretending local AI works.
 *
 * Note the latency rule from docs/REQUIREMENTS.md: this pipeline is
 * a cascaded ASR -> LLM -> TTS chain, so even when deployed it must
 * be measured against the ≤2s first-audio budget before it carries
 * live calls. Gemini Live (direct audio-to-audio) stays primary.
 */

export interface LocalAiContext {
  callId?: string;
  /** Caller phone number (never log it unmasked). */
  phone?: string;
  /** Business facts context (from the KB) the local model may use. */
  kbContext?: string;
}

export interface LocalAiPipeline {
  /** True only when the real model servers are configured and reachable. */
  isAvailable(): boolean;
  /** Kriti: Nepali telephony speech -> text. Input: 16 kHz PCM. */
  transcribe(pcm: Buffer, ctx?: LocalAiContext): Promise<string>;
  /** Qwen: text in -> response text out (KB-grounded, never invent facts). */
  respond(text: string, ctx?: LocalAiContext): Promise<string>;
  /** Swar: response text -> spoken audio (PCM buffer). */
  synthesize(text: string, ctx?: LocalAiContext): Promise<Buffer>;
}

/** Typed error thrown by every UnavailableLocalAi method. */
export class LocalAiUnavailableError extends Error {
  readonly code = "LOCAL_AI_UNAVAILABLE" as const;

  constructor(message = "Local AI pipeline is not configured on this deployment") {
    super(message);
    this.name = "LocalAiUnavailableError";
  }
}

export function isLocalAiUnavailable(err: unknown): err is LocalAiUnavailableError {
  return err instanceof LocalAiUnavailableError;
}

/**
 * Default implementation until the owner deploys Kriti/Qwen/Swar:
 * reports unavailable and throws a typed error from every method,
 * so callers can distinguish "not configured" from a real failure.
 */
export class UnavailableLocalAi implements LocalAiPipeline {
  isAvailable(): boolean {
    return false;
  }

  async transcribe(_pcm: Buffer, _ctx?: LocalAiContext): Promise<string> {
    throw new LocalAiUnavailableError("Kriti ASR is not configured (KRITI_URL unset / LOCAL_AI_ENABLED=false)");
  }

  async respond(_text: string, _ctx?: LocalAiContext): Promise<string> {
    throw new LocalAiUnavailableError("Qwen local LLM is not configured (QWEN_URL unset / LOCAL_AI_ENABLED=false)");
  }

  async synthesize(_text: string, _ctx?: LocalAiContext): Promise<Buffer> {
    throw new LocalAiUnavailableError("Swar TTS is not configured (SWAR_URL unset / LOCAL_AI_ENABLED=false)");
  }
}
