/**
 * Environment configuration. Fails closed:
 * starting in live mode without the required secrets throws instead
 * of silently running unauthenticated or without an AI backend.
 */

import { loadVoiceSample, type VoiceSample } from "./gemini/voiceSample";

export interface AppConfig {
  geminiApiKey: string | null;
  openlineApiKey: string | null;
  openlineServerUrl: string;
  deviceAuthSecret: string | null;
  port: number;
  liveMode: boolean;
  /** Prebuilt Gemini voice name (VOICE_NAME); null -> session default ("Leda"). */
  voiceName: string | null;
  /**
   * Replicated (custom) voice loaded from VOICE_SAMPLE_PATH, already
   * validated + normalised to 24 kHz PCM (see src/gemini/voiceSample.ts).
   * Null when no sample is configured. The audio itself is never logged.
   */
  voiceSample: VoiceSample | null;
  /**
   * Master switch for actually SENDING the replicated voice in Live
   * session setup (VOICE_REPLICATION=on). Default off: the Gemini
   * Developer API (AI Studio key) accepts replicated_voice_config on
   * gemini-3.8-live but silently ignores it — replication only works
   * on the TTS models and on Vertex AI for allowlisted projects
   * (see docs/VOICE-PLAN.md). The sample is still loaded/validated
   * at startup either way, so a future Vertex move needs no rework.
   */
  voiceReplicationEnabled: boolean;
  /** Local open-source AI pipeline (Kriti -> Qwen -> Swar). Default off. */
  localAiEnabled: boolean;
  kritiUrl: string | null;
  qwenUrl: string | null;
  swarUrl: string | null;
}

export function loadConfig(
  env: NodeJS.ProcessEnv = process.env,
  options: { requireLive?: boolean } = {},
): AppConfig {
  const requireLive = options.requireLive ?? false;

  const geminiApiKey = env.GEMINI_API_KEY?.trim() || null;
  const deviceAuthSecret = env.DEVICE_AUTH_SECRET?.trim() || null;

  if (requireLive) {
    if (!geminiApiKey) {
      throw new Error(
        "GEMINI_API_KEY is required in live mode. Set it in the server environment only — never on the phone or in git.",
      );
    }
    if (!deviceAuthSecret) {
      throw new Error(
        "DEVICE_AUTH_SECRET is required in live mode. The device channel must be authenticated.",
      );
    }
  }

  // Custom voice: when VOICE_SAMPLE_PATH is set, load + validate the
  // recording NOW so a bad file aborts startup with the loader's
  // plain-language error instead of failing the first live call.
  const voiceSamplePath = env.VOICE_SAMPLE_PATH?.trim() || null;
  const voiceSample = voiceSamplePath ? loadVoiceSample(voiceSamplePath) : null;

  const rawPort = env.PORT?.trim();
  const port = rawPort ? Number.parseInt(rawPort, 10) : 8080;
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`Invalid PORT value: ${rawPort}`);
  }

  return {
    geminiApiKey,
    openlineApiKey: env.OPENLINE_API_KEY?.trim() || null,
    openlineServerUrl: env.OPENLINE_SERVER_URL?.trim() || "http://127.0.0.1:8081",
    deviceAuthSecret,
    port,
    liveMode: requireLive,
    voiceName: env.VOICE_NAME?.trim() || null,
    voiceSample,
    voiceReplicationEnabled: env.VOICE_REPLICATION?.trim() === "on",
    // Local AI stays disabled unless explicitly switched on AND the
    // model server URLs are provided by the owner (see src/ai/localAi.ts).
    // Parsed here, unused while disabled.
    localAiEnabled: /^(1|true|yes)$/i.test(env.LOCAL_AI_ENABLED?.trim() ?? ""),
    kritiUrl: env.KRITI_URL?.trim() || null,
    qwenUrl: env.QWEN_URL?.trim() || null,
    swarUrl: env.SWAR_URL?.trim() || null,
  };
}
