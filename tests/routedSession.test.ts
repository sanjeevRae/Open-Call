import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { ModelRouter } from "../src/ai/modelRouter";
import {
  RoutedGeminiSession,
  createRoutedGeminiSide,
  isQuotaError,
  type InnerGeminiAdapter,
  type ModelSwitchEvent,
} from "../src/gemini/routedSession";
import { Logger } from "../src/log";

const PRIMARY = "gemini-3.8-live";
const BACKUP1 = "gemini-3.1-flash-live-preview";
const BACKUP2 = "gemini-2.5-flash-native-audio-preview-12-2025";

class FakeAdapter extends EventEmitter {
  readonly sent: Buffer[] = [];
  connectCalls = 0;
  connectedWith: string | undefined;
  closedFlag = false;

  constructor(readonly model: string) {
    super();
  }

  connect(resumptionHandle?: string): void {
    this.connectCalls += 1;
    this.connectedWith = resumptionHandle;
  }

  sendAudio(pcm16k: Buffer): void {
    this.sent.push(pcm16k);
  }

  markSpeechEnd(): void {}

  close(): void {
    this.closedFlag = true;
  }

  getResumptionHandle(): string {
    return `handle-for-${this.model}`;
  }
}

function harness(options: { maxSwitchesPerCall?: number } = {}) {
  const router = new ModelRouter();
  const created: FakeAdapter[] = [];
  const createAdapter = (model: string): InnerGeminiAdapter => {
    const adapter = new FakeAdapter(model);
    created.push(adapter);
    return adapter as unknown as InnerGeminiAdapter;
  };
  const side = createRoutedGeminiSide({
    router,
    callId: "call-1",
    sessionOptions: { apiKey: "test-key" },
    createAdapter,
    maxSwitchesPerCall: options.maxSwitchesPerCall,
    logger: new Logger(() => {}),
  });
  return { router, created, side };
}

function quotaError(): Error {
  return new Error("429 RESOURCE_EXHAUSTED: quota exceeded for this model");
}

test("isQuotaError: matches 429 / RESOURCE_EXHAUSTED / quota / rate limit / status 429 only", () => {
  assert.equal(isQuotaError(new Error("got 429 from API")), true);
  assert.equal(isQuotaError(new Error("RESOURCE_EXHAUSTED")), true);
  assert.equal(isQuotaError(new Error("Quota exceeded")), true);
  assert.equal(isQuotaError(new Error("rate limit hit")), true);
  assert.equal(isQuotaError(Object.assign(new Error("nope"), { status: 429 })), true);
  assert.equal(isQuotaError(new Error("socket exploded")), false);
  assert.equal(isQuotaError(null), false);
  assert.equal(isQuotaError("429"), false);
});

test("(a) starts on the primary model and forwards audio + latency", () => {
  const { router, created, side } = harness();
  assert.equal(created.length, 1);
  assert.equal(created[0].model, PRIMARY);
  assert.equal(created[0].connectCalls, 1);
  assert.equal(side.model, PRIMARY);

  const latencies: number[] = [];
  side.on("turnLatency", (ms: number) => latencies.push(ms));
  side.sendAudio(Buffer.alloc(320));
  assert.equal(created[0].sent.length, 1);

  created[0].emit("turnLatency", 123);
  assert.deepEqual(latencies, [123]);
  const primary = router.getStatus().find((m) => m.id === PRIMARY);
  assert.equal(primary?.health, "healthy");
  side.close();
});

test("(b) quota error on primary -> switch to backup1, audio follows, router recorded the 429", () => {
  const { router, created, side } = harness();
  const switches: ModelSwitchEvent[] = [];
  side.on("modelSwitch", (ev: ModelSwitchEvent) => switches.push(ev));

  side.sendAudio(Buffer.alloc(320));
  created[0].emit("error", quotaError());

  assert.equal(created.length, 2);
  assert.equal(created[1].model, BACKUP1);
  assert.equal(created[1].connectCalls, 1);
  // Cross-model switch = FRESH session: the previous model's
  // resumption handle must NOT be passed (handles are same-model
  // only, even though the old adapter could have supplied one).
  assert.equal(created[1].connectedWith, undefined);
  assert.equal(created[0].closedFlag, true);
  assert.deepEqual(switches, [{ from: PRIMARY, to: BACKUP1, kind: "429" }]);
  assert.equal(side.model, BACKUP1);
  assert.equal(side.switches, 1);

  const primary = router.getStatus().find((m) => m.id === PRIMARY);
  assert.equal(primary?.health, "unhealthy");
  assert.equal(primary?.lastError, "429");

  side.sendAudio(Buffer.alloc(320));
  assert.equal(created[0].sent.length, 1, "old adapter receives no more audio");
  assert.equal(created[1].sent.length, 1, "new adapter receives the audio");
  side.close();
});

test("(c) quota errors through all models -> one terminal 'all unavailable' error, no loop", () => {
  const { router, created, side } = harness();
  const errors: Error[] = [];
  side.on("error", (err: Error) => errors.push(err));

  created[0].emit("error", quotaError());
  created[1].emit("error", quotaError());
  created[2].emit("error", quotaError());

  assert.equal(created.length, 3);
  assert.equal(created[2].model, BACKUP2);
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /all gemini models unavailable/i);
  assert.equal(side.model, null);
  assert.equal(router.pinnedModel("call-1"), null);

  // Late errors from torn-down adapters change nothing. (The drain
  // listener stands in for the adapter's own error sink — a bare
  // EventEmitter throws on 'error' with no listener at all.)
  created[2].on("error", () => {});
  created[2].emit("error", quotaError());
  assert.equal(errors.length, 1);
  assert.equal(created.length, 3);
  side.close();
});

test("(d) non-quota error is forwarded without switching", () => {
  const { router, created, side } = harness();
  const errors: Error[] = [];
  side.on("error", (err: Error) => errors.push(err));

  created[0].emit("error", new Error("socket exploded"));

  assert.equal(errors.length, 1);
  assert.equal(errors[0].message, "socket exploded");
  assert.equal(created.length, 1, "no new adapter created");
  assert.equal(side.model, PRIMARY);
  assert.equal(router.pinnedModel("call-1"), PRIMARY);
  const primary = router.getStatus().find((m) => m.id === PRIMARY);
  assert.notEqual(primary?.health, "unhealthy");
  side.close();
});

test("(e) switch cap is respected: cap of 1 stops after the first switch", () => {
  const { created, side } = harness({ maxSwitchesPerCall: 1 });
  const errors: Error[] = [];
  side.on("error", (err: Error) => errors.push(err));

  created[0].emit("error", quotaError());
  assert.equal(created.length, 2);
  assert.equal(created[1].model, BACKUP1);

  created[1].emit("error", quotaError());
  assert.equal(created.length, 2, "backup2 never created — cap hit");
  assert.equal(errors.length, 1);
  assert.match(errors[0].message, /all gemini models unavailable/i);
  side.close();
});

test("(f) sendAudio before start / after close never throws; close is idempotent", () => {
  const router = new ModelRouter();
  const created: FakeAdapter[] = [];
  const side = new RoutedGeminiSession({
    router,
    callId: "call-x",
    sessionOptions: { apiKey: "test-key" },
    createAdapter: (model: string) => {
      const adapter = new FakeAdapter(model);
      created.push(adapter);
      return adapter as unknown as InnerGeminiAdapter;
    },
    logger: new Logger(() => {}),
  });

  assert.doesNotThrow(() => side.sendAudio(Buffer.alloc(320)));
  side.start();
  assert.doesNotThrow(() => side.sendAudio(Buffer.alloc(320)));
  assert.equal(created[0].sent.length, 1);
  side.close();
  assert.doesNotThrow(() => side.sendAudio(Buffer.alloc(320)));
  assert.doesNotThrow(() => side.markSpeechEnd());
  assert.doesNotThrow(() => side.close());
  assert.equal(router.pinnedModel("call-x"), null, "close released the router pin");
});

test("(g) unexpected inner close -> switch with kind 'disconnect'", () => {
  const { created, side } = harness();
  const switches: ModelSwitchEvent[] = [];
  side.on("modelSwitch", (ev: ModelSwitchEvent) => switches.push(ev));

  created[0].emit("close");

  assert.equal(created.length, 2);
  assert.equal(created[1].model, BACKUP1);
  assert.deepEqual(switches, [{ from: PRIMARY, to: BACKUP1, kind: "disconnect" }]);
  side.close();
});
