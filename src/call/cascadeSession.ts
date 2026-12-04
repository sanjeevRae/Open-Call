/**
 * CascadeSession — a GeminiSide (the orchestrator's AI-side shape)
 * backed by a cascaded LocalAiPipeline instead of Gemini Live:
 *
 *   caller PCM (16 kHz) --sendAudio--> turn buffer
 *   markSpeechEnd -> transcribe -> KB lookup -> respond -> synthesize
 *                    (per sentence) -> 'audio' events (24 kHz PCM)
 *
 * This is the session used when AI_ENGINE=nepvoice: the pipeline is
 * the owner's NepVoice service (src/ai/nepvoiceClient.ts). It is a
 * turn-based cascade, NOT audio-to-audio, so behaviour differs from
 * Gemini Live in ways the orchestrator already tolerates:
 *
 * - Turns run only on markSpeechEnd (phone-side VAD decides when the
 *   caller finished). Turns are serialised: a queued turn starts
 *   only after the previous one finished or was cancelled.
 * - 'turnLatency' is measured from markSpeechEnd to the FIRST audio
 *   emitted for the turn. Cascade turns are slower than Gemini's —
 *   deployments should raise the orchestrator's fallbackLatencyMs
 *   (guidance: ~6000 ms; see docs/PLAN.md, 2026-12-04 decision).
 * - Barge-in: while the session is speaking (emitting a turn's
 *   audio), incoming caller audio with real energy (RMS at/above
 *   the threshold) cancels the rest of the turn: 'interrupted' is
 *   emitted, the generation counter invalidates every pending stage
 *   of the old turn (a stale generation emits NOTHING further), and
 *   the turn buffer restarts from the interrupting chunk.
 *
 * KB grounding (same hard rule as the Gemini path): the caller's
 * text is looked up in the KnowledgeBase BEFORE respond is called.
 * A miss emits 'transfer' with reason 'kb-miss' and respond is never
 * called — the pipeline only ever phrases facts the KB supplied via
 * kbContext; it never invents.
 *
 * Disclosure: on the FIRST answered turn of the call, the KB
 * disclosure line (the same line buildSystemInstruction puts first
 * for Gemini) is synthesized and emitted as audio BEFORE the reply
 * sentences, so the caller hears the AI disclosure + consent ask
 * before any business content. It is synthesized through the same
 * pipeline (the agent's own voice), once per call. A first turn
 * that KB-misses transfers without it — the human takes that call.
 *
 * Events: 'audio' (Buffer, 24 kHz PCM), 'interrupted',
 *         'error' (Error), 'transfer' (reason string),
 *         'turnLatency' (ms number),
 *         'transcript' ({ role: 'user' | 'assistant', text }).
 * close() emits nothing, ever: it only cancels the in-flight turn.
 */

import { EventEmitter } from "node:events";
import type { KnowledgeBase } from "../kb/knowledgeBase";
import type { LocalAiContext, LocalAiPipeline } from "../ai/localAi";

export interface CascadeSessionOptions {
  pipeline: LocalAiPipeline;
  /** Business KB for grounding + the disclosure line. Null = every turn KB-misses. */
  kb?: KnowledgeBase | null;
  callId?: string;
  /** Caller phone number (passed to the pipeline context; never logged here). */
  phone?: string;
  /**
   * RMS level (0..1) at/above which caller audio arriving while the
   * session is speaking counts as barge-in. Default 0.03.
   */
  bargeInRmsThreshold?: number;
  /**
   * Minimum buffered audio (bytes) for markSpeechEnd to start a
   * turn. Default 320 bytes = 10 ms of 16 kHz s16le — anything less
   * is treated as no speech at all.
   */
  minTurnBytes?: number;
}

const DEFAULT_BARGE_IN_RMS = 0.03;
const DEFAULT_MIN_TURN_BYTES = 320;

/** Mean-square level of a 16-bit LE PCM buffer, normalised to 0..1. */
function rmsLevel(pcm: Buffer): number {
  const samples = Math.floor(pcm.length / 2);
  if (samples === 0) return 0;
  let sumSquares = 0;
  for (let i = 0; i < samples; i++) {
    const v = pcm.readInt16LE(i * 2) / 32768;
    sumSquares += v * v;
  }
  return Math.sqrt(sumSquares / samples);
}

/**
 * Split reply text into speakable sentences. Handles Latin
 * terminators and the Nepali danda (।), keeping the terminator
 * attached to its sentence.
 */
export function splitSentences(text: string): string[] {
  const parts = text.match(/[^.!?।]+[.!?।]+["'”’)\]]*\s*|[^.!?।]+$/g) ?? [];
  return parts.map((s) => s.trim()).filter((s) => s.length > 0);
}

export class CascadeSession extends EventEmitter {
  private readonly pipeline: LocalAiPipeline;
  private readonly kb: KnowledgeBase | null;
  private readonly callId?: string;
  private readonly phone?: string;
  private readonly bargeInRmsThreshold: number;
  private readonly minTurnBytes: number;

  private chunks: Buffer[] = [];
  private speaking = false;
  private closed = false;
  private generation = 0;
  private disclosureDone = false;
  private turnChain: Promise<void> = Promise.resolve();

  constructor(options: CascadeSessionOptions) {
    super();
    this.pipeline = options.pipeline;
    this.kb = options.kb ?? null;
    this.callId = options.callId;
    this.phone = options.phone;
    this.bargeInRmsThreshold = options.bargeInRmsThreshold ?? DEFAULT_BARGE_IN_RMS;
    this.minTurnBytes = options.minTurnBytes ?? DEFAULT_MIN_TURN_BYTES;
  }

  /** Stream one chunk of 16 kHz PCM caller audio into the turn buffer. */
  sendAudio(pcm16k: Buffer): void {
    if (this.closed) return;
    if (this.speaking && rmsLevel(pcm16k) >= this.bargeInRmsThreshold) {
      // Barge-in: cancel the in-flight turn's remaining output and
      // restart the buffer from this chunk (it is the start of the
      // caller's new utterance).
      this.generation++;
      this.speaking = false;
      this.chunks = [pcm16k];
      this.emit("interrupted");
      return;
    }
    this.chunks.push(pcm16k);
  }

  /**
   * The caller finished speaking: snapshot the buffer and queue the
   * turn. Trivially short buffers (a click, a breath) are dropped.
   */
  markSpeechEnd(): void {
    if (this.closed) return;
    const pcm = Buffer.concat(this.chunks);
    this.chunks = [];
    if (pcm.length < this.minTurnBytes) return;
    const startedAtMs = Date.now();
    this.turnChain = this.turnChain
      .then(() => this.runTurn(pcm, startedAtMs))
      .catch(() => undefined);
  }

  /** Cancel any in-flight turn and go silent. Emits nothing. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.generation++;
    this.speaking = false;
    this.chunks = [];
  }

  private isCurrent(gen: number): boolean {
    return !this.closed && gen === this.generation;
  }

  private async runTurn(pcm: Buffer, startedAtMs: number): Promise<void> {
    if (this.closed) return;
    const gen = ++this.generation;
    const ctx: LocalAiContext = { callId: this.callId, phone: this.phone };
    let latencyEmitted = false;

    const emitAudio = (buf: Buffer): boolean => {
      if (!this.isCurrent(gen)) return false;
      this.speaking = true;
      this.emit("audio", buf);
      if (!latencyEmitted) {
        latencyEmitted = true;
        this.emit("turnLatency", Date.now() - startedAtMs);
      }
      return true;
    };

    try {
      const text = await this.pipeline.transcribe(pcm, ctx);
      if (!this.isCurrent(gen)) return;
      if (!text.trim()) return; // nothing intelligible was said
      this.emit("transcript", { role: "user", text });

      // KB grounding gate: miss = hand off, never call respond.
      const entry = this.kb ? this.kb.lookup(text) : null;
      if (!entry) {
        this.emit("transfer", "kb-miss");
        return;
      }

      const reply = await this.pipeline.respond(text, { ...ctx, kbContext: entry.answer });
      if (!this.isCurrent(gen)) return;

      // First answered turn: the disclosure line is spoken first,
      // in the agent's own voice, before any business content.
      if (!this.disclosureDone && this.kb) {
        const disclosureAudio = await this.pipeline.synthesize(this.kb.disclosureLine, ctx);
        if (!this.isCurrent(gen)) return;
        if (emitAudio(disclosureAudio)) this.disclosureDone = true;
      }

      for (const sentence of splitSentences(reply)) {
        if (!this.isCurrent(gen)) return;
        const audio = await this.pipeline.synthesize(sentence, ctx);
        if (!this.isCurrent(gen)) return;
        emitAudio(audio);
      }

      if (this.isCurrent(gen)) {
        this.emit("transcript", { role: "assistant", text: reply });
      }
    } catch (err) {
      if (this.isCurrent(gen)) {
        this.emit("error", err instanceof Error ? err : new Error(String(err)));
      }
    } finally {
      if (gen === this.generation) this.speaking = false;
    }
  }
}
