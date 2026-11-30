import { test } from "node:test";
import assert from "node:assert/strict";
import { AudioBridge, FRAME_BYTES } from "../src/audio/audioBridge";

function constantPcm(samples: number, value: number): Buffer {
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) buf.writeInt16LE(value, i * 2);
  return buf;
}

function sinePcm(samples: number, freqHz: number, rate = 24000): Buffer {
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    buf.writeInt16LE(Math.round(12000 * Math.sin((2 * Math.PI * freqHz * i) / rate)), i * 2);
  }
  return buf;
}

test("output sample count is approximately 2/3 of input (24k -> 16k)", () => {
  const bridge = new AudioBridge();
  bridge.push(constantPcm(24000, 1000)); // 1 second at 24 kHz
  const frames = bridge.drain();
  const outSamples = frames.reduce((acc, f) => acc + f.length / 2, 0);
  // 1s in -> ~1s out at 16k = 16000 samples, minus a few held at the edge.
  assert.ok(Math.abs(outSamples - 16000) <= 320, `got ${outSamples}`);
  const stats = bridge.getStats();
  assert.ok(Math.abs(stats.outputSamples / stats.inputSamples - 2 / 3) < 0.01);
});

test("every emitted frame is exactly 640 bytes (20 ms at 16 kHz)", () => {
  const bridge = new AudioBridge();
  bridge.push(sinePcm(12000, 440));
  const frames = bridge.drain();
  assert.ok(frames.length > 0);
  for (const frame of frames) assert.equal(frame.length, FRAME_BYTES);
});

test("constant input stays (near-)constant after conversion", () => {
  const bridge = new AudioBridge();
  bridge.push(constantPcm(4800, 5000));
  const frames = bridge.drain();
  assert.ok(frames.length > 0);
  const v = frames[0].readInt16LE(100);
  assert.ok(Math.abs(v - 5000) < 50, `got ${v}`);
});

test("odd-byte chunk splits are reassembled, not dropped or corrupted", () => {
  const whole = new AudioBridge();
  whole.push(constantPcm(4800, 3000));
  const wholeFrames = whole.drain().length;

  const split = new AudioBridge();
  const pcm = constantPcm(4800, 3000);
  split.push(pcm.subarray(0, 101)); // odd length: splits a sample
  split.push(pcm.subarray(101, 5001)); // odd length again
  split.push(pcm.subarray(5001));
  const splitFrames = split.drain().length;

  assert.ok(Math.abs(splitFrames - wholeFrames) <= 1, `${splitFrames} vs ${wholeFrames}`);
  assert.equal(split.getStats().inputSamples, 4800);
});

test("flush() clears queued and partial audio (barge-in)", () => {
  const bridge = new AudioBridge();
  bridge.push(constantPcm(4800, 4000));
  assert.ok(bridge.queuedFrames > 0);
  bridge.flush();
  assert.equal(bridge.queuedFrames, 0);
  assert.equal(bridge.drain().length, 0);
  assert.equal(bridge.getStats().inputSamples, 0);
  // And the bridge still works after a flush.
  bridge.push(constantPcm(4800, 4000));
  assert.ok(bridge.drain().length > 0);
});

test("jitter queue drops oldest frames on overflow", () => {
  const bridge = new AudioBridge({ maxQueuedFrames: 2 });
  bridge.push(constantPcm(24000, 1000)); // ~50 frames worth
  assert.ok(bridge.queuedFrames <= 2);
  assert.ok(bridge.getStats().framesDropped > 0);
});
