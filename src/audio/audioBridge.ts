/**
 * AudioBridge — Gemini Live output -> OpenLine input.
 *
 * Gemini Live returns 24 kHz, 16-bit LE, mono PCM.
 * OpenLine expects      16 kHz, 16-bit LE, mono PCM, in 20 ms frames
 *                       (320 samples = 640 bytes per frame).
 *
 * So this module does a streaming 3:2 resample (24k -> 16k) and
 * re-frames the result, with a small jitter queue on the output.
 *
 * Design notes / correctness:
 * - Input chunks may split a sample across two chunks (odd byte
 *   count); the dangling byte is carried into the next chunk.
 * - The anti-alias smoothing is a 3-tap FIR [0.25, 0.5, 0.25] applied
 *   to the *input-rate* signal before decimation. An earlier draft of
 *   this code indexed the FIR past the end of its work array at chunk
 *   edges and produced garbage / crashes. Here every FIR read goes
 *   through sampleAt(), which clamps indices to the received range
 *   (edge replication), so no read can ever go out of bounds — at the
 *   cost of holding back the last output sample(s) until one more
 *   input sample arrives (a sub-millisecond delay).
 * - Decimation is 3:2 by linear interpolation between smoothed
 *   samples at source positions 0, 1.5, 3.0, 4.5, ... — no sample is
 *   ever fabricated from data we have not received.
 * - Output frames collect in a bounded jitter queue. If the consumer
 *   falls behind and the queue overflows, the OLDEST frames are
 *   dropped: for a live call, stale audio is worse than a gap.
 * - flush() clears everything (input history, partial frame, queue).
 *   Call it on barge-in (Gemini `interrupted`) so no stale AI audio
 *   is played after the customer starts speaking.
 */

export const INPUT_SAMPLE_RATE = 24000;
export const OUTPUT_SAMPLE_RATE = 16000;
export const FRAME_SAMPLES = 320; // 20 ms at 16 kHz
export const FRAME_BYTES = FRAME_SAMPLES * 2; // 640
export const DEFAULT_MAX_QUEUED_FRAMES = 50; // 1 s of audio

export interface AudioBridgeStats {
  inputSamples: number;
  outputSamples: number;
  framesEmitted: number;
  framesDropped: number;
}

export class AudioBridge {
  private readonly maxQueuedFrames: number;

  /** Dangling byte from a chunk that split a 16-bit sample. */
  private pendingByte: number | null = null;

  /**
   * All input samples received since the last flush, as int16 values.
   * Kept whole for simplicity at call scale (a 10-minute call at
   * 24 kHz is 14.4M samples); indices are absolute since flush.
   */
  private input: number[] = [];

  /** Source position (in input samples) of the next output sample. */
  private nextOutputPos = 0;

  /** Partial output frame being filled, as int16 values. */
  private partialFrame: number[] = [];

  /** Completed frames waiting for the consumer (the jitter queue). */
  private queue: Buffer[] = [];

  private framesEmitted = 0;
  private framesDropped = 0;
  private outputSamples = 0;

  constructor(options: { maxQueuedFrames?: number } = {}) {
    this.maxQueuedFrames = options.maxQueuedFrames ?? DEFAULT_MAX_QUEUED_FRAMES;
    if (this.maxQueuedFrames <= 0) throw new Error("maxQueuedFrames must be positive");
  }

  /** Clamped sample read: indices outside the received range replicate the edge sample. */
  private sampleAt(index: number): number {
    if (this.input.length === 0) return 0;
    const clamped = Math.min(this.input.length - 1, Math.max(0, index));
    return this.input[clamped];
  }

  /** 3-tap FIR-smoothed value at integer input index i. Never reads out of bounds. */
  private smoothedAt(i: number): number {
    return 0.25 * this.sampleAt(i - 1) + 0.5 * this.sampleAt(i) + 0.25 * this.sampleAt(i + 1);
  }

  /**
   * Push one chunk of 24 kHz PCM from Gemini. Completed 20 ms frames
   * are queued; call drain() (or readFrame()) to get them.
   * Returns the number of frames queued by this chunk.
   */
  push(chunk: Buffer): number {
    // Reassemble samples, carrying a dangling byte across chunks.
    let bytes: Buffer = chunk;
    if (this.pendingByte !== null) {
      bytes = Buffer.concat([Buffer.from([this.pendingByte]), chunk]);
      this.pendingByte = null;
    }
    if (bytes.length % 2 === 1) {
      this.pendingByte = bytes[bytes.length - 1];
      bytes = bytes.subarray(0, bytes.length - 1);
    }
    for (let off = 0; off + 1 < bytes.length; off += 2) {
      this.input.push(bytes.readInt16LE(off));
    }

    let queued = 0;
    // Emit an output sample only when the smoothed value at
    // ceil(pos) is fully determined, i.e. input index ceil(pos)+1
    // has actually arrived. This is the edge-safety condition.
    while (Math.ceil(this.nextOutputPos) + 1 < this.input.length) {
      const pos = this.nextOutputPos;
      const lo = Math.floor(pos);
      const hi = Math.ceil(pos);
      const frac = pos - lo;
      const value =
        frac === 0
          ? this.smoothedAt(lo)
          : this.smoothedAt(lo) * (1 - frac) + this.smoothedAt(hi) * frac;

      this.partialFrame.push(clampInt16(Math.round(value)));
      this.outputSamples += 1;
      this.nextOutputPos += 1.5; // 24k -> 16k is a 3:2 ratio

      if (this.partialFrame.length === FRAME_SAMPLES) {
        const frame = Buffer.alloc(FRAME_BYTES);
        for (let i = 0; i < FRAME_SAMPLES; i++) {
          frame.writeInt16LE(this.partialFrame[i], i * 2);
        }
        this.partialFrame = [];
        this.enqueueFrame(frame);
        queued += 1;
      }
    }
    return queued;
  }

  private enqueueFrame(frame: Buffer): void {
    this.queue.push(frame);
    this.framesEmitted += 1;
    while (this.queue.length > this.maxQueuedFrames) {
      this.queue.shift(); // drop oldest — live audio must not go stale
      this.framesDropped += 1;
    }
  }

  /** Next queued 20 ms frame, or undefined when the queue is empty. */
  readFrame(): Buffer | undefined {
    return this.queue.shift();
  }

  /** All queued frames, in order. */
  drain(): Buffer[] {
    const out = this.queue;
    this.queue = [];
    return out;
  }

  get queuedFrames(): number {
    return this.queue.length;
  }

  /** Barge-in: discard every trace of in-flight AI audio. */
  flush(): void {
    this.pendingByte = null;
    this.input = [];
    this.nextOutputPos = 0;
    this.partialFrame = [];
    this.queue = [];
  }

  getStats(): AudioBridgeStats {
    return {
      inputSamples: this.input.length,
      outputSamples: this.outputSamples,
      framesEmitted: this.framesEmitted,
      framesDropped: this.framesDropped,
    };
  }
}

function clampInt16(v: number): number {
  return Math.max(-32768, Math.min(32767, v));
}
