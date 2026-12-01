/**
 * Gemini Live session manager (one instance per call).
 *
 * Current model: gemini-3.8-live (see docs/RESEARCH.md — the older
 * "gemini-2.5-flash native audio" references are stale).
 *
 * Protocol essentials (verified against ai.google.dev):
 * - WebSocket: wss://generativelanguage.googleapis.com/ws/
 *   google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent
 * - The setup message MUST be the first message on the socket.
 * - Audio in:  16 kHz, 16-bit LE, mono PCM, streamed as base64 chunks.
 * - Audio out: 24 kHz, 16-bit LE, mono PCM (convert with AudioBridge).
 * - A single connection lives ~10 minutes; the server sends GoAway
 *   before dropping it. With session resumption enabled, the
 *   resumption handle stays valid for 2 hours, so we reconnect with
 *   the handle instead of losing the conversation.
 * - Context-window compression is enabled so long calls do not die
 *   when the context fills up.
 * - Barge-in: when the server sends serverContent.interrupted=true,
 *   the caller must stop playback immediately (AudioBridge.flush()).
 *
 * The API key comes from the server environment only. It is never
 * sent to the phone and never logged.
 *
 * Testability: a WebSocket factory can be injected, so unit tests can
 * drive this class with a fake socket and no network.
 */

import { WebSocket } from "ws";
import { KnowledgeBase } from "../kb/knowledgeBase";
import { LatencyTracker } from "../latency/tracker";
import type { VoiceSample } from "./voiceSample";

export const GEMINI_LIVE_MODEL = "gemini-3.8-live";
export const GEMINI_LIVE_URL =
  "wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent";

/** Minimal socket surface this class needs (satisfied by `ws`). */
export interface LiveSocket {
  send(data: string): void;
  close(): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

export type LiveSocketFactory = (url: string, apiKey: string) => LiveSocket;

const defaultSocketFactory: LiveSocketFactory = (url, apiKey) =>
  new WebSocket(url, { headers: { "x-goog-api-key": apiKey } }) as unknown as LiveSocket;

export interface GeminiLiveSessionOptions {
  apiKey: string;
  model?: string;
  kb?: KnowledgeBase | null;
  voiceName?: string;
  /**
   * Replicated (custom) voice sample — see src/gemini/voiceSample.ts.
   * The sample is only SENT when voiceReplicationEnabled is also
   * true (see below); otherwise the prebuilt voice is used.
   */
  voiceSample?: VoiceSample | null;
  /**
   * Whether to actually send replicatedVoiceConfig in the setup.
   * Default false. The Gemini Developer API (AI Studio key) accepts
   * the field on gemini-3.8-live but silently ignores it — voice
   * replication there works only on the TTS models; on Live it
   * requires Vertex AI with an allowlisted project (Google staff,
   * AI Developers Forum, 2026-10-27; see docs/VOICE-PLAN.md). Only
   * enable on a Vertex/allowlisted deployment.
   */
  voiceReplicationEnabled?: boolean;
  socketFactory?: LiveSocketFactory;
  tracker?: LatencyTracker;
  autoReconnectOnGoAway?: boolean;
  onAudio?: (pcm24k: Buffer) => void;
  onInterrupted?: () => void;
  onTurnComplete?: () => void;
  onSetupComplete?: () => void;
  onGoAway?: (timeLeft: string | undefined) => void;
  onTransferRequest?: (reason: string) => void;
  onError?: (err: Error) => void;
  onClose?: () => void;
}

/** The system instruction: KB-grounded, disclosure first, no invented facts. */
export function buildSystemInstruction(kb: KnowledgeBase | null | undefined): string {
  const business = kb?.businessName || "the business";
  const disclosure =
    kb?.disclosureLine ||
    "Hello, this is an AI assistant. This call may be recorded to help us serve you. Is it okay to continue?";
  return [
    `You are the phone assistant for ${business}, speaking on a live phone call.`,
    `At the very start of the call, say this disclosure and wait for a yes before continuing: "${disclosure}"`,
    `Answer ONLY using facts returned by the lookup_kb tool. If lookup_kb finds nothing, say you do not know and use transfer_to_human — never guess.`,
    `NEVER invent prices, discounts, times, availability, or any fact. If it is not in the knowledge base, it does not exist.`,
    `Keep answers short and natural for a phone call: one or two sentences at a time.`,
    `Speak in the customer's language (Nepali or English) and match it.`,
    `When speaking Nepali, use natural Kathmandu Nepali with the respectful तपाईं register.`,
    `Never substitute Hindi words or Hindi-style pronunciation for Nepali.`,
    `Pronounce numbers, prices in rupees (रुपैयाँ) and dates in natural Nepali.`,
    `Keep a consistent voice and pronunciation throughout the call.`,
  ].join("\n");
}

const TOOL_DECLARATIONS = [
  {
    functionDeclarations: [
      {
        name: "lookup_kb",
        description:
          "Look up a fact about the business (services, prices, hours, location) in the knowledge base. Always use this before stating any fact.",
        parameters: {
          type: "OBJECT",
          properties: {
            query: { type: "STRING", description: "What the customer is asking about." },
          },
          required: ["query"],
        },
      },
      {
        name: "transfer_to_human",
        description:
          "Hand the call to a human. Use when the knowledge base has no answer, the customer asks for a human, or the request is about money/commitments you cannot verify.",
        parameters: {
          type: "OBJECT",
          properties: {
            reason: { type: "STRING", description: "Why the hand-off is needed." },
          },
          required: ["reason"],
        },
      },
    ],
  },
];

export class GeminiLiveSession {
  private readonly options: GeminiLiveSessionOptions;
  private readonly tracker: LatencyTracker;
  private socket: LiveSocket | null = null;
  private isOpen = false;
  private resumptionHandle: string | null = null;
  private speechEndAtMs: number | null = null;
  private firstAudioForTurn = false;
  transferRequested = false;

  constructor(options: GeminiLiveSessionOptions) {
    if (!options.apiKey) {
      throw new Error("GeminiLiveSession requires an API key (server environment only).");
    }
    this.options = options;
    this.tracker = options.tracker ?? new LatencyTracker();
  }

  get latencyTracker(): LatencyTracker {
    return this.tracker;
  }

  /** Current session-resumption handle, or null if none has been issued yet. */
  getResumptionHandle(): string | null {
    return this.resumptionHandle;
  }

  getLatencyStats() {
    return this.tracker.getStats();
  }

  /** Open the socket and send the setup message first, before any audio. */
  connect(resumptionHandle?: string): void {
    if (resumptionHandle) this.resumptionHandle = resumptionHandle;
    const factory = this.options.socketFactory ?? defaultSocketFactory;
    const socket = factory(GEMINI_LIVE_URL, this.options.apiKey);
    this.socket = socket;

    socket.on("open", () => {
      this.isOpen = true;
      socket.send(JSON.stringify({ setup: this.buildSetup() }));
    });
    socket.on("message", (data: unknown) => {
      try {
        this.handleMessage(typeof data === "string" ? data : String(data));
      } catch (err) {
        this.options.onError?.(err instanceof Error ? err : new Error(String(err)));
      }
    });
    socket.on("error", (err: unknown) => {
      this.options.onError?.(err instanceof Error ? err : new Error(String(err)));
    });
    socket.on("close", () => {
      this.isOpen = false;
      this.options.onClose?.();
    });
  }

  private buildSetup(): Record<string, unknown> {
    // The replicated voice is sent ONLY when explicitly enabled:
    // on the Gemini Developer API the field is accepted but silently
    // ignored, so sending it by default would waste ~1 MB of setup
    // payload per session and pretend a custom voice is in use when
    // it is not (see docs/VOICE-PLAN.md). When enabled (Vertex /
    // allowlisted), the sample wins over voiceName: the owner
    // explicitly recorded/supplied this voice. The sample goes ONLY
    // in this setup message (10-20 s of PCM) — there is no separate
    // upload or training.
    const useReplicatedVoice =
      this.options.voiceReplicationEnabled === true && Boolean(this.options.voiceSample);
    return {
      model: `models/${this.options.model ?? GEMINI_LIVE_MODEL}`,
      generationConfig: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: useReplicatedVoice
            ? {
                replicatedVoiceConfig: {
                  voiceSampleAudio: this.options.voiceSample!.pcm24k.toString("base64"),
                  mimeType: this.options.voiceSample!.mimeType,
                },
              }
            : {
                prebuiltVoiceConfig: { voiceName: this.options.voiceName ?? "Leda" },
              },
        },
      },
      systemInstruction: {
        parts: [{ text: buildSystemInstruction(this.options.kb) }],
      },
      tools: TOOL_DECLARATIONS,
      // VAD / turn detection tuned for the <=2s budget: react fast at
      // both ends of speech, short silence before deciding a turn ended.
      realtimeInputConfig: {
        automaticActivityDetection: {
          disabled: false,
          startOfSpeechSensitivity: "START_SENSITIVITY_HIGH",
          endOfSpeechSensitivity: "END_SENSITIVITY_HIGH",
          prefixPaddingMs: 100,
          silenceDurationMs: 350,
        },
      },
      // Session resumption: empty object asks the server to issue a
      // handle; a stored handle resumes the previous session.
      sessionResumption: this.resumptionHandle ? { handle: this.resumptionHandle } : {},
      contextWindowCompression: { slidingWindow: {} },
    };
  }

  /** Call when the device/VAD signals the customer stopped speaking. */
  markSpeechEnd(nowMs: number = Date.now()): void {
    this.speechEndAtMs = nowMs;
    this.firstAudioForTurn = false;
  }

  /** Stream one chunk of 16 kHz PCM call audio to Gemini. */
  sendAudio(pcm16k: Buffer): void {
    if (!this.socket || !this.isOpen) throw new Error("Gemini Live session is not open");
    this.socket.send(
      JSON.stringify({
        realtimeInput: {
          audio: { data: pcm16k.toString("base64"), mimeType: "audio/pcm;rate=16000" },
        },
      }),
    );
  }

  /** Handle one raw server message. Public so tests can drive it. */
  handleMessage(raw: string): void {
    const msg = JSON.parse(raw) as Record<string, any>;

    if (msg.setupComplete) {
      this.options.onSetupComplete?.();
      return;
    }

    if (msg.sessionResumptionUpdate) {
      const update = msg.sessionResumptionUpdate;
      if (update.resumable && typeof update.newHandle === "string") {
        this.resumptionHandle = update.newHandle;
      }
    }

    if (msg.goAway) {
      const timeLeft = msg.goAway.timeLeft as string | undefined;
      this.options.onGoAway?.(timeLeft);
      // The connection is about to be dropped (~10 min limit). Resume
      // on a fresh socket with the stored handle instead of losing
      // the call's context.
      if (this.options.autoReconnectOnGoAway !== false && this.resumptionHandle) {
        const handle = this.resumptionHandle;
        this.socket?.close();
        this.connect(handle);
      }
      return;
    }

    if (msg.toolCall?.functionCalls) {
      this.handleToolCalls(msg.toolCall.functionCalls);
    }

    const content = msg.serverContent;
    if (content) {
      if (content.interrupted === true) {
        // Barge-in: caller flushes playback immediately.
        this.options.onInterrupted?.();
      }
      const parts = content.modelTurn?.parts ?? [];
      for (const part of parts) {
        const inline = part.inlineData;
        if (inline?.data && typeof inline.data === "string") {
          if (this.speechEndAtMs !== null && !this.firstAudioForTurn) {
            this.firstAudioForTurn = true;
            this.tracker.recordTurn(this.speechEndAtMs, Date.now());
          }
          this.options.onAudio?.(Buffer.from(inline.data, "base64"));
        }
      }
      if (content.turnComplete === true) {
        this.speechEndAtMs = null;
        this.firstAudioForTurn = false;
        this.options.onTurnComplete?.();
      }
    }
  }

  private handleToolCalls(calls: Array<Record<string, any>>): void {
    const functionResponses = calls.map((call) => {
      const name = String(call.name ?? "");
      const args = (call.args ?? {}) as Record<string, unknown>;
      let result: Record<string, unknown>;

      if (name === "lookup_kb") {
        result = this.lookupKb(String(args.query ?? ""));
      } else if (name === "transfer_to_human") {
        const reason = String(args.reason ?? "unspecified");
        this.transferRequested = true;
        this.options.onTransferRequest?.(reason);
        result = {
          status: "transfer_requested",
          instruction: "Tell the customer a person will take over the call shortly.",
        };
      } else {
        result = { error: `Unknown tool: ${name}` };
      }

      return { id: call.id, name, response: { result } };
    });

    if (!this.socket || !this.isOpen) return;
    this.socket.send(JSON.stringify({ toolResponse: { functionResponses } }));
  }

  private lookupKb(query: string): Record<string, unknown> {
    const kb = this.options.kb;
    if (!kb) {
      return { found: false, instruction: "No knowledge base loaded. Say you do not know and offer a human." };
    }
    const entry = kb.lookup(query);
    if (!entry) {
      return {
        found: false,
        instruction:
          "This is not in the knowledge base. Do NOT invent an answer. Say you do not know and use transfer_to_human.",
      };
    }
    return { found: true, topic: entry.topic, answer: entry.answer };
  }

  close(): void {
    this.socket?.close();
    this.socket = null;
    this.isOpen = false;
  }
}
