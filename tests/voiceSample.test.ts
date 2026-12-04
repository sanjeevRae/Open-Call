import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  loadVoiceSample,
  parseVoiceSample,
  VOICE_SAMPLE_MIME_TYPE,
} from "../src/gemini/voiceSample";
import {
  GeminiLiveSession,
  buildSystemInstruction,
  type LiveSocket,
} from "../src/gemini/liveSession";
import { loadConfig } from "../src/config";

/** Build a standard 44-byte-header WAV buffer of constant-amplitude PCM. */
function wavBuffer(seconds: number, sampleRate: number, channels = 1): Buffer {
  const frames = Math.round(seconds * sampleRate);
  const dataBytes = frames * channels * 2;
  const buf = Buffer.alloc(44 + dataBytes);
  buf.write("RIFF", 0, "ascii");
  buf.writeUInt32LE(36 + dataBytes, 4);
  buf.write("WAVE", 8, "ascii");
  buf.write("fmt ", 12, "ascii");
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(channels, 22);
  buf.writeUInt32LE(sampleRate, 24);
  buf.writeUInt32LE(sampleRate * channels * 2, 28);
  buf.writeUInt16LE(channels * 2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36, "ascii");
  buf.writeUInt32LE(dataBytes, 40);
  for (let i = 0; i < frames * channels; i++) buf.writeInt16LE(1000, 44 + i * 2);
  return buf;
}

// -- (a) loader ------------------------------------------------------

test("loader: valid 15s 24kHz mono WAV passes through at 24kHz", () => {
  const sample = parseVoiceSample(wavBuffer(15, 24000), "ok.wav");
  assert.equal(sample.mimeType, VOICE_SAMPLE_MIME_TYPE);
  assert.equal(sample.pcm24k.length, 15 * 24000 * 2);
});

test("loader: 3s sample is rejected, naming the 10-20s window", () => {
  assert.throws(() => parseVoiceSample(wavBuffer(3, 24000), "short.wav"), /10-20 seconds/);
});

test("loader: 30s sample is rejected as too long", () => {
  assert.throws(() => parseVoiceSample(wavBuffer(30, 24000), "long.wav"), /10-20 seconds/);
});

test("loader: stereo WAV is rejected with a mono instruction", () => {
  assert.throws(() => parseVoiceSample(wavBuffer(15, 24000, 2), "stereo.wav"), /mono/);
});

test("loader: 16kHz WAV is resampled to the expected 24kHz length", () => {
  const sample = parseVoiceSample(wavBuffer(15, 16000), "16k.wav");
  assert.equal(sample.pcm24k.length, 15 * 24000 * 2);
  // Constant input stays (near-)constant through FIR + interpolation.
  assert.equal(sample.pcm24k.readInt16LE(2 * 12000), 1000);
});

test("loader: 48kHz WAV is resampled to the expected 24kHz length", () => {
  const sample = parseVoiceSample(wavBuffer(12, 48000), "48k.wav");
  assert.equal(sample.pcm24k.length, 12 * 24000 * 2);
});

test("loader: headerless raw PCM is accepted as 24kHz", () => {
  const raw = Buffer.alloc(15 * 24000 * 2);
  const sample = parseVoiceSample(raw, "raw.pcm");
  assert.equal(sample.pcm24k.length, raw.length);
});

test("loader: unsupported sample rate is rejected", () => {
  assert.throws(() => parseVoiceSample(wavBuffer(15, 22050), "22k.wav"), /not supported/);
});

test("loader: loadVoiceSample reads a real file; missing file errors clearly", () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-sample-"));
  try {
    const path = join(dir, "voice.wav");
    writeFileSync(path, wavBuffer(15, 24000));
    const sample = loadVoiceSample(path);
    assert.equal(sample.pcm24k.length, 15 * 24000 * 2);
    assert.throws(() => loadVoiceSample(join(dir, "nope.wav")), /not found/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// -- (b) session setup payload ----------------------------------------

class FakeLiveSocket extends EventEmitter {
  readonly sent: string[] = [];
  send(data: string): void {
    this.sent.push(data);
  }
  close(): void {}
}

function setupPayload(sessionOptions: Record<string, unknown>): Record<string, any> {
  const socket = new FakeLiveSocket();
  const session = new GeminiLiveSession({
    apiKey: "test-key",
    socketFactory: () => socket as unknown as LiveSocket,
    ...sessionOptions,
  } as never);
  session.connect();
  socket.emit("open");
  assert.equal(socket.sent.length, 1);
  return JSON.parse(socket.sent[0]).setup;
}

test("setup: sample + VOICE_REPLICATION on -> payload uses replicated_voice_config only", () => {
  const sample = parseVoiceSample(wavBuffer(15, 24000), "ok.wav");
  const setup = setupPayload({ voiceSample: sample, voiceName: "Leda", voiceReplicationEnabled: true });
  const voiceConfig = setup.generationConfig.speechConfig.voiceConfig;
  assert.ok(voiceConfig.replicatedVoiceConfig, "replicatedVoiceConfig must be present");
  assert.equal(voiceConfig.replicatedVoiceConfig.mimeType, "audio/pcm;rate=24000");
  assert.equal(
    Buffer.from(voiceConfig.replicatedVoiceConfig.voiceSampleAudio, "base64").length,
    sample.pcm24k.length,
  );
  assert.equal(voiceConfig.prebuiltVoiceConfig, undefined);
});

test("setup: sample present but replication OFF (default) -> prebuilt voice, sample NOT sent", () => {
  const sample = parseVoiceSample(wavBuffer(15, 24000), "ok.wav");
  // No voiceReplicationEnabled flag at all: the Developer API would
  // silently ignore the sample, so it must not be in the payload.
  const setup = setupPayload({ voiceSample: sample });
  const voiceConfig = setup.generationConfig.speechConfig.voiceConfig;
  assert.equal(voiceConfig.replicatedVoiceConfig, undefined);
  assert.deepEqual(voiceConfig, { prebuiltVoiceConfig: { voiceName: "Leda" } });

  const setupNamed = setupPayload({ voiceSample: sample, voiceName: "Aoede", voiceReplicationEnabled: false });
  assert.deepEqual(setupNamed.generationConfig.speechConfig.voiceConfig, {
    prebuiltVoiceConfig: { voiceName: "Aoede" },
  });
});

test("setup: without a sample, prebuilt path is unchanged (default Leda)", () => {
  const setup = setupPayload({});
  const voiceConfig = setup.generationConfig.speechConfig.voiceConfig;
  assert.deepEqual(voiceConfig, { prebuiltVoiceConfig: { voiceName: "Leda" } });

  const setupKore = setupPayload({ voiceName: "Kore" });
  assert.deepEqual(setupKore.generationConfig.speechConfig.voiceConfig, {
    prebuiltVoiceConfig: { voiceName: "Kore" },
  });
});

// -- (c) config --------------------------------------------------------

test("config: VOICE_SAMPLE_PATH unset -> voiceSample null", () => {
  const config = loadConfig({});
  assert.equal(config.voiceSample, null);
  assert.equal(config.voiceName, null);
});

test("config: VOICE_REPLICATION defaults off; only the exact value 'on' enables it", () => {
  assert.equal(loadConfig({}).voiceReplicationEnabled, false);
  assert.equal(loadConfig({ VOICE_REPLICATION: "off" }).voiceReplicationEnabled, false);
  assert.equal(loadConfig({ VOICE_REPLICATION: "true" }).voiceReplicationEnabled, false);
  assert.equal(loadConfig({ VOICE_REPLICATION: "1" }).voiceReplicationEnabled, false);
  assert.equal(loadConfig({ VOICE_REPLICATION: "on" }).voiceReplicationEnabled, true);
});

test("config: missing sample file in live mode is a clear startup error", () => {
  assert.throws(
    () =>
      loadConfig(
        {
          AI_ENGINE: "gemini",
          GEMINI_API_KEY: "k",
          DEVICE_AUTH_SECRET: "s",
          VOICE_SAMPLE_PATH: "/nonexistent/voice.wav",
        },
        { requireLive: true },
      ),
    /Voice sample file not found/,
  );
});

test("config: valid sample file loads at startup; VOICE_NAME flows through", () => {
  const dir = mkdtempSync(join(tmpdir(), "voice-config-"));
  try {
    const path = join(dir, "voice.wav");
    writeFileSync(path, wavBuffer(15, 24000));
    const config = loadConfig(
      {
        AI_ENGINE: "gemini",
        GEMINI_API_KEY: "k",
        DEVICE_AUTH_SECRET: "s",
        VOICE_SAMPLE_PATH: path,
        VOICE_NAME: "Leda",
      },
      { requireLive: true },
    );
    assert.ok(config.voiceSample);
    assert.equal(config.voiceSample.pcm24k.length, 15 * 24000 * 2);
    assert.equal(config.voiceSample.mimeType, VOICE_SAMPLE_MIME_TYPE);
    assert.equal(config.voiceName, "Leda");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// -- (d) system instruction: Nepali persona ----------------------------

test("system instruction: Nepali persona rules are present alongside the existing rules", () => {
  const instruction = buildSystemInstruction(null);
  // Pre-existing rules stay.
  assert.match(instruction, /AI assistant/);
  assert.match(instruction, /NEVER invent prices/);
  // Round-3 persona rules.
  assert.match(instruction, /natural Kathmandu Nepali/);
  assert.match(instruction, /तपाईं/);
  assert.match(instruction, /Never substitute Hindi words or Hindi-style pronunciation/);
  assert.match(instruction, /रुपैयाँ/);
  assert.match(instruction, /consistent voice and pronunciation/);
});
