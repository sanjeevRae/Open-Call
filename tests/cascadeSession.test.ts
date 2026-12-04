import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { CascadeSession, splitSentences } from "../src/call/cascadeSession";
import { KnowledgeBase } from "../src/kb/knowledgeBase";
import type { LocalAiContext, LocalAiPipeline } from "../src/ai/localAi";

// -- fakes ---------------------------------------------------------------

const DISCLOSURE = "DISCLOSURE LINE";

function makeKb(): KnowledgeBase {
  return new KnowledgeBase({
    businessName: "Test Biz",
    disclosureLine: DISCLOSURE,
    entries: [
      { id: "price", topic: "price", keywords: ["price"], answer: "The price is ten rupees." },
    ],
  });
}

class FakePipeline implements LocalAiPipeline {
  transcriptText = "what is the price";
  replyText = "The price is ten rupees. Anything else?";
  transcribeCalls = 0;
  respondCalls: { text: string; ctx?: LocalAiContext }[] = [];
  synthCalls: string[] = [];
  synthGate: ((text: string) => Promise<void>) | null = null;
  transcribeError: Error | null = null;

  isAvailable(): boolean {
    return true;
  }
  async transcribe(_pcm: Buffer, _ctx?: LocalAiContext): Promise<string> {
    this.transcribeCalls++;
    if (this.transcribeError) throw this.transcribeError;
    return this.transcriptText;
  }
  async respond(text: string, ctx?: LocalAiContext): Promise<string> {
    this.respondCalls.push({ text, ctx });
    return this.replyText;
  }
  async synthesize(text: string, _ctx?: LocalAiContext): Promise<Buffer> {
    this.synthCalls.push(text);
    if (this.synthGate) await this.synthGate(text);
    return Buffer.from(text, "utf8"); // the spoken text IS the fake audio
  }
}

/** One 20 ms frame of loud 16 kHz PCM (RMS ~0.3 — real speech energy). */
function loudChunk(): Buffer {
  const buf = Buffer.alloc(640);
  for (let i = 0; i < buf.length; i += 2) buf.writeInt16LE(10000, i);
  return buf;
}

async function until(cond: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (cond()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(`timed out waiting for: ${what}`);
}

// -- sentence splitting ----------------------------------------------------

test("splitSentences: latin terminators and the Nepali danda", () => {
  assert.deepEqual(splitSentences("One. Two? Three!"), ["One.", "Two?", "Three!"]);
  assert.deepEqual(splitSentences("Namaste। K cha?"), ["Namaste।", "K cha?"]);
  assert.deepEqual(splitSentences("No terminator"), ["No terminator"]);
  assert.deepEqual(splitSentences("  "), []);
});

// -- full turn ---------------------------------------------------------------

test("cascade: a full turn transcribes, grounds in the KB, speaks disclosure first, then sentences", async () => {
  const pipeline = new FakePipeline();
  const session = new CascadeSession({ pipeline, kb: makeKb(), callId: "call-1" });

  const audios: Buffer[] = [];
  const transcripts: { role: string; text: string }[] = [];
  let latency: number | null = null;
  session.on("audio", (b: Buffer) => audios.push(b));
  session.on("transcript", (t: { role: string; text: string }) => transcripts.push(t));
  session.on("turnLatency", (ms: number) => {
    latency = ms;
  });

  const assistantDone = new Promise<void>((resolve) => {
    session.on("transcript", (t: { role: string }) => {
      if (t.role === "assistant") resolve();
    });
  });

  session.sendAudio(loudChunk());
  session.markSpeechEnd();
  await assistantDone;

  // Disclosure first (agent's own voice), then one audio per sentence.
  assert.deepEqual(
    audios.map((b) => b.toString("utf8")),
    [DISCLOSURE, "The price is ten rupees.", "Anything else?"],
  );
  // Transcripts: caller first, assistant (full reply) last.
  assert.deepEqual(transcripts[0], { role: "user", text: "what is the price" });
  assert.deepEqual(transcripts[transcripts.length - 1], {
    role: "assistant",
    text: "The price is ten rupees. Anything else?",
  });
  // Latency to first audio was reported exactly once, as a number.
  assert.ok(latency !== null && latency >= 0);
  // respond was called once, grounded with the KB answer as context.
  assert.equal(pipeline.respondCalls.length, 1);
  assert.equal(pipeline.respondCalls[0].ctx?.kbContext, "The price is ten rupees.");
  assert.equal(pipeline.respondCalls[0].ctx?.callId, "call-1");

  // Second turn: disclosure is NOT repeated.
  const audiosBefore = audios.length;
  const secondDone = new Promise<void>((resolve) => {
    const onT = (t: { role: string }) => {
      if (t.role === "assistant") {
        session.removeListener("transcript", onT);
        resolve();
      }
    };
    session.on("transcript", onT);
  });
  session.sendAudio(loudChunk());
  session.markSpeechEnd();
  await secondDone;
  assert.equal(audios.length - audiosBefore, 2); // just the two sentences
  session.close();
});

// -- KB miss -------------------------------------------------------------------

test("cascade: a KB miss emits transfer 'kb-miss' and never calls respond", async () => {
  const pipeline = new FakePipeline();
  pipeline.transcriptText = "do you sell helicopters";
  const session = new CascadeSession({ pipeline, kb: makeKb(), callId: "call-2" });
  const audios: Buffer[] = [];
  session.on("audio", (b: Buffer) => audios.push(b));

  const transferred = once(session, "transfer");
  session.sendAudio(loudChunk());
  session.markSpeechEnd();
  const [reason] = await transferred;

  assert.equal(reason, "kb-miss");
  assert.equal(pipeline.respondCalls.length, 0);
  assert.equal(audios.length, 0);
  session.close();
});

// -- barge-in --------------------------------------------------------------------

test("cascade: loud caller audio while speaking interrupts and suppresses the rest of the turn", async () => {
  const pipeline = new FakePipeline();
  pipeline.replyText = "First sentence. Second sentence. Third sentence.";
  let releaseSecond: (() => void) | null = null;
  let secondStarted: (() => void) | null = null;
  const secondGate = new Promise<void>((resolve) => {
    releaseSecond = resolve;
  });
  const secondBegan = new Promise<void>((resolve) => {
    secondStarted = resolve;
  });
  pipeline.synthGate = async (text) => {
    if (text === "Second sentence.") {
      secondStarted!();
      await secondGate; // hold the turn mid-synthesis
    }
  };

  const session = new CascadeSession({ pipeline, kb: makeKb(), callId: "call-3" });
  const audios: string[] = [];
  session.on("audio", (b: Buffer) => audios.push(b.toString("utf8")));
  const interrupted = once(session, "interrupted");

  session.sendAudio(loudChunk());
  session.markSpeechEnd();
  await secondBegan; // disclosure + first sentence are out; second is in flight
  assert.deepEqual(audios, [DISCLOSURE, "First sentence."]);

  session.sendAudio(loudChunk()); // caller talks over the agent
  await interrupted;
  releaseSecond!();
  await until(() => pipeline.synthCalls.length >= 3, "second sentence synthesis to settle");
  await new Promise((r) => setTimeout(r, 25)); // let any stale emission happen (it must not)

  // The interrupted turn emitted nothing further; sentence three was
  // never even synthesized.
  assert.deepEqual(audios, [DISCLOSURE, "First sentence."]);
  assert.ok(!pipeline.synthCalls.includes("Third sentence."));
  session.close();
});

// -- errors -----------------------------------------------------------------------

test("cascade: a transcribe failure emits 'error' with the original error", async () => {
  const pipeline = new FakePipeline();
  pipeline.transcribeError = new Error("asr down");
  const session = new CascadeSession({ pipeline, kb: makeKb(), callId: "call-4" });
  const errored = once(session, "error");
  session.sendAudio(loudChunk());
  session.markSpeechEnd();
  const [err] = await errored;
  assert.equal((err as Error).message, "asr down");
  assert.equal(pipeline.respondCalls.length, 0);
  session.close();
});

test("cascade: markSpeechEnd with no buffered audio starts no turn", async () => {
  const pipeline = new FakePipeline();
  const session = new CascadeSession({ pipeline, kb: makeKb(), callId: "call-5" });
  session.markSpeechEnd();
  await new Promise((r) => setTimeout(r, 25));
  assert.equal(pipeline.transcribeCalls, 0);
  session.close();
});
