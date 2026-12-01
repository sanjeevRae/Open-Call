/**
 * Voice sample loader for Gemini Live replicated (custom) voices.
 *
 * Instead of a prebuilt voice name, a Live session can be given a
 * short recording of a real voice: the setup payload carries it as
 * speechConfig.voiceConfig.replicatedVoiceConfig and the model
 * speaks in that voice for the whole session. No upload or training
 * happens in advance — the sample (10-20 seconds, PCM s16le) is sent
 * once, in the setup message (see Google's Live API "Configure
 * language and voice" doc).
 *
 * This module loads the owner's recording from disk and normalises
 * it to exactly what the API wants: mono PCM s16le at 24 kHz.
 *
 * Accepted input:
 * - A WAV file (16-bit PCM, mono) at 16000 / 24000 / 44100 / 48000 Hz.
 *   Other rates are rejected rather than silently mangled.
 * - A headerless raw PCM s16le file, assumed to already be 24 kHz
 *   mono (there is no header to say otherwise — document your file).
 *
 * Resampling reuses the AudioBridge approach (src/audio/audioBridge.ts):
 * a 3-tap FIR [0.25, 0.5, 0.25] over edge-clamped reads, then linear
 * interpolation at fractional source positions. The bridge itself is
 * a streaming 24k -> 16k frame pump, so it cannot be reused as a
 * whole-file arbitrary-rate converter; the algorithm is the same.
 *
 * Duration is validated against the documented 10-20 s window with a
 * small tolerance (8-25 s accepted): too short gives the model too
 * little voice to replicate, too long just bloats the setup payload.
 *
 * Dependency-free: Node fs + Buffer only.
 */

import { readFileSync } from "node:fs";

export const VOICE_SAMPLE_SAMPLE_RATE = 24000;
export const VOICE_SAMPLE_MIME_TYPE = "audio/pcm;rate=24000";

/** Documented window is 10-20 s; accept a little slack either side. */
export const VOICE_SAMPLE_MIN_SECONDS = 8;
export const VOICE_SAMPLE_MAX_SECONDS = 25;

const ACCEPTED_SAMPLE_RATES = [16000, 24000, 44100, 48000];

export interface VoiceSample {
  /** Mono PCM s16le at 24 kHz, ready to base64 into the setup payload. */
  pcm24k: Buffer;
  mimeType: typeof VOICE_SAMPLE_MIME_TYPE;
}

/**
 * Load and validate a voice sample file. Throws an Error with a
 * plain-language message on any problem — config loading calls this
 * at startup so a bad file fails fast, before the first call.
 */
export function loadVoiceSample(filePath: string): VoiceSample {
  let data: Buffer;
  try {
    data = readFileSync(filePath);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      throw new Error(`Voice sample file not found: ${filePath} (VOICE_SAMPLE_PATH)`);
    }
    throw new Error(`Voice sample file could not be read: ${filePath} (${String(err)})`);
  }
  return parseVoiceSample(data, filePath);
}

/** Validate + normalise already-read sample bytes. Exported for tests. */
export function parseVoiceSample(data: Buffer, source: string = "<buffer>"): VoiceSample {
  const extracted = extractPcm(data, source);
  const sampleRate = extracted.sampleRate;
  let pcm = extracted.pcm;
  if (pcm.length % 2 === 1) pcm = pcm.subarray(0, pcm.length - 1);
  const inputSamples = pcm.length / 2;
  const seconds = inputSamples / sampleRate;
  if (seconds < VOICE_SAMPLE_MIN_SECONDS || seconds > VOICE_SAMPLE_MAX_SECONDS) {
    throw new Error(
      `Voice sample ${source} is ${seconds.toFixed(1)}s long. The recording must be ` +
        `10-20 seconds (accepted window ${VOICE_SAMPLE_MIN_SECONDS}-${VOICE_SAMPLE_MAX_SECONDS}s): ` +
        `long enough for the model to learn the voice, short enough to send in the session setup.`,
    );
  }

  const pcm24k = sampleRate === VOICE_SAMPLE_SAMPLE_RATE ? Buffer.from(pcm) : resampleTo24k(pcm, sampleRate);
  return { pcm24k, mimeType: VOICE_SAMPLE_MIME_TYPE };
}

interface ExtractedPcm {
  /** Raw 16-bit LE mono PCM bytes (a view into the input buffer). */
  pcm: Buffer;
  sampleRate: number;
}

/**
 * Pull the PCM payload + format out of a WAV file, or treat the
 * whole buffer as raw PCM s16le at 24 kHz when there is no RIFF
 * header. All format problems throw with a fix-it message.
 */
function extractPcm(data: Buffer, source: string): ExtractedPcm {
  const isRiff =
    data.length >= 12 && data.toString("ascii", 0, 4) === "RIFF" && data.toString("ascii", 8, 12) === "WAVE";
  if (!isRiff) {
    // Headerless raw PCM: nothing declares a rate, so the file is
    // taken to be 24 kHz mono s16le already. Say so in the docs for
    // VOICE_SAMPLE_PATH — a WAV export is the safer route.
    return { pcm: data, sampleRate: VOICE_SAMPLE_SAMPLE_RATE };
  }

  let format: { audioFormat: number; channels: number; sampleRate: number; bitsPerSample: number } | null = null;
  let payload: Buffer | null = null;

  // Walk the RIFF chunks (word-aligned: odd sizes carry a pad byte).
  for (let offset = 12; offset + 8 <= data.length; ) {
    const chunkId = data.toString("ascii", offset, offset + 4);
    const chunkSize = data.readUInt32LE(offset + 4);
    const bodyStart = offset + 8;
    const bodyEnd = Math.min(bodyStart + chunkSize, data.length);

    if (chunkId === "fmt " && chunkSize >= 16) {
      format = {
        audioFormat: data.readUInt16LE(bodyStart),
        channels: data.readUInt16LE(bodyStart + 2),
        sampleRate: data.readUInt32LE(bodyStart + 4),
        bitsPerSample: data.readUInt16LE(bodyStart + 14),
      };
    } else if (chunkId === "data") {
      payload = data.subarray(bodyStart, bodyEnd);
    }
    if (format && payload) break;
    offset = bodyStart + chunkSize + (chunkSize % 2);
  }

  if (!format) throw new Error(`Voice sample ${source}: WAV file has no fmt chunk — re-export it as a standard WAV.`);
  if (!payload) throw new Error(`Voice sample ${source}: WAV file has no data chunk — re-export it as a standard WAV.`);
  if (format.audioFormat !== 1) {
    throw new Error(
      `Voice sample ${source}: WAV audio format ${format.audioFormat} is not PCM. Export as uncompressed 16-bit PCM WAV.`,
    );
  }
  if (format.bitsPerSample !== 16) {
    throw new Error(`Voice sample ${source}: ${format.bitsPerSample}-bit audio. Export as 16-bit PCM WAV.`);
  }
  if (format.channels !== 1) {
    throw new Error(
      `Voice sample ${source}: ${format.channels} channels (stereo). The replicated voice must be a single ` +
        `speaker in mono — re-record or re-export as mono.`,
    );
  }
  if (!ACCEPTED_SAMPLE_RATES.includes(format.sampleRate)) {
    throw new Error(
      `Voice sample ${source}: sample rate ${format.sampleRate} Hz is not supported. ` +
        `Use one of ${ACCEPTED_SAMPLE_RATES.join(" / ")} Hz (24000 preferred).`,
    );
  }
  return { pcm: payload, sampleRate: format.sampleRate };
}

/**
 * Whole-buffer resample to 24 kHz, following the AudioBridge
 * approach: FIR-smooth with edge-clamped reads, then linearly
 * interpolate at fractional source positions. Output length is
 * round(inputSamples * 24000 / srcRate) samples.
 */
function resampleTo24k(pcm: Buffer, srcRate: number): Buffer {
  const inputSamples = pcm.length / 2;
  const outputSamples = Math.round((inputSamples * VOICE_SAMPLE_SAMPLE_RATE) / srcRate);
  const out = Buffer.alloc(outputSamples * 2);
  const step = srcRate / VOICE_SAMPLE_SAMPLE_RATE;

  const sampleAt = (index: number): number => {
    const clamped = Math.min(inputSamples - 1, Math.max(0, index));
    return pcm.readInt16LE(clamped * 2);
  };
  const smoothedAt = (i: number): number => 0.25 * sampleAt(i - 1) + 0.5 * sampleAt(i) + 0.25 * sampleAt(i + 1);

  for (let j = 0; j < outputSamples; j++) {
    const pos = j * step;
    const lo = Math.floor(pos);
    const hi = Math.ceil(pos);
    const frac = pos - lo;
    const value = frac === 0 ? smoothedAt(lo) : smoothedAt(lo) * (1 - frac) + smoothedAt(hi) * frac;
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(value))), j * 2);
  }
  return out;
}
