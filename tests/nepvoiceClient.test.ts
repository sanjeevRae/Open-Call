import { test } from "node:test";
import assert from "node:assert/strict";
import {
  HttpNepVoicePipeline,
  NepVoiceError,
  type FetchImpl,
} from "../src/ai/nepvoiceClient";
import { loadConfig } from "../src/config";

// -- fake fetch helpers ------------------------------------------------

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    arrayBuffer: async () => new ArrayBuffer(0),
  } as unknown as Response;
}

function audioResponse(bytes: Buffer): Response {
  return {
    ok: true,
    status: 200,
    json: async () => {
      throw new Error("not json");
    },
    arrayBuffer: async () =>
      bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer,
  } as unknown as Response;
}

// -- health ------------------------------------------------------------

test("nepvoice client: health ok -> refreshHealth true and isAvailable true", async () => {
  const urls: string[] = [];
  const fetchImpl: FetchImpl = async (url) => {
    urls.push(url);
    return jsonResponse({ ok: true });
  };
  const pipeline = new HttpNepVoicePipeline({ baseUrl: "http://127.0.0.1:9100/", fetchImpl });
  assert.equal(await pipeline.refreshHealth(), true);
  assert.equal(pipeline.isAvailable(), true);
  // Trailing slash on the base URL must not produce a double slash.
  assert.ok(urls.every((u) => u === "http://127.0.0.1:9100/health"));
});

test("nepvoice client: failed health check -> unavailable, not an exception", async () => {
  const fetchImpl: FetchImpl = async () => {
    throw new Error("connection refused");
  };
  const pipeline = new HttpNepVoicePipeline({ baseUrl: "http://127.0.0.1:9100", fetchImpl });
  assert.equal(await pipeline.refreshHealth(), false);
  assert.equal(pipeline.isAvailable(), false);
});

test("nepvoice client: health body without ok:true counts as unavailable", async () => {
  const fetchImpl: FetchImpl = async () => jsonResponse({ ok: false });
  const pipeline = new HttpNepVoicePipeline({ baseUrl: "http://127.0.0.1:9100", fetchImpl });
  assert.equal(await pipeline.refreshHealth(), false);
});

// -- stages ------------------------------------------------------------

test("nepvoice client: transcribe posts raw PCM bytes and returns the text", async () => {
  const pcm = Buffer.alloc(640, 7);
  let seenUrl = "";
  let seenContentType = "";
  let seenBody: Uint8Array | null = null;
  const fetchImpl: FetchImpl = async (url, init) => {
    if (url.endsWith("/health")) return jsonResponse({ ok: true });
    seenUrl = url;
    seenContentType = (init?.headers as Record<string, string>)["content-type"];
    seenBody = init?.body as Uint8Array;
    return jsonResponse({ text: "namaste, price kati ho?" });
  };
  const pipeline = new HttpNepVoicePipeline({ baseUrl: "http://svc:9100", fetchImpl });
  const text = await pipeline.transcribe(pcm);
  assert.equal(text, "namaste, price kati ho?");
  assert.equal(seenUrl, "http://svc:9100/transcribe");
  assert.equal(seenContentType, "application/octet-stream");
  assert.deepEqual(Buffer.from(seenBody!), pcm);
});

test("nepvoice client: respond posts text + context and returns the reply text", async () => {
  let seenBody: unknown = null;
  const fetchImpl: FetchImpl = async (url, init) => {
    if (url.endsWith("/health")) return jsonResponse({ ok: true });
    seenBody = JSON.parse(String(init?.body));
    return jsonResponse({ text: "The price is ten rupees." });
  };
  const pipeline = new HttpNepVoicePipeline({ baseUrl: "http://svc:9100", fetchImpl });
  const reply = await pipeline.respond("what is the price", {
    callId: "call-1",
    kbContext: "The price is ten rupees.",
  });
  assert.equal(reply, "The price is ten rupees.");
  assert.deepEqual(seenBody, {
    text: "what is the price",
    context: { callId: "call-1", kbContext: "The price is ten rupees." },
  });
});

test("nepvoice client: synthesize posts JSON and returns the raw PCM bytes", async () => {
  const pcm = Buffer.from([1, 2, 3, 4, 5, 6]);
  const fetchImpl: FetchImpl = async (url) => {
    if (url.endsWith("/health")) return jsonResponse({ ok: true });
    return audioResponse(pcm);
  };
  const pipeline = new HttpNepVoicePipeline({ baseUrl: "http://svc:9100", fetchImpl });
  const out = await pipeline.synthesize("namaste");
  assert.deepEqual(out, pcm);
});

// -- errors --------------------------------------------------------------

test("nepvoice client: non-2xx throws a NepVoiceError naming the stage", async () => {
  const fetchImpl: FetchImpl = async (url) => {
    if (url.endsWith("/health")) return jsonResponse({ ok: true });
    return jsonResponse({ error: "boom" }, 503);
  };
  const pipeline = new HttpNepVoicePipeline({ baseUrl: "http://svc:9100", fetchImpl });
  await assert.rejects(
    () => pipeline.transcribe(Buffer.alloc(320)),
    (err: unknown) => {
      assert.ok(err instanceof NepVoiceError);
      assert.equal((err as NepVoiceError).stage, "transcribe");
      assert.match((err as Error).message, /HTTP 503/);
      return true;
    },
  );
});

test("nepvoice client: a hung request times out with a NepVoiceError naming the stage", async () => {
  const fetchImpl: FetchImpl = (_url, init) =>
    new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new Error("aborted by client")));
    });
  const pipeline = new HttpNepVoicePipeline({
    baseUrl: "http://svc:9100",
    timeoutMs: 25,
    fetchImpl,
  });
  await assert.rejects(
    () => pipeline.respond("hello"),
    (err: unknown) => {
      assert.ok(err instanceof NepVoiceError);
      assert.equal((err as NepVoiceError).stage, "respond");
      assert.match((err as Error).message, /timed out after 25ms/);
      return true;
    },
  );
});

test("nepvoice client: a JSON body without text is a typed stage error", async () => {
  const fetchImpl: FetchImpl = async (url) => {
    if (url.endsWith("/health")) return jsonResponse({ ok: true });
    return jsonResponse({ nope: true });
  };
  const pipeline = new HttpNepVoicePipeline({ baseUrl: "http://svc:9100", fetchImpl });
  await assert.rejects(
    () => pipeline.synthesize("hello"),
    (err: unknown) => {
      // synthesize reads raw bytes, so an empty body is its failure mode;
      // use respond for the missing-text check below instead.
      assert.ok(err instanceof NepVoiceError);
      return true;
    },
  );
  await assert.rejects(
    () => pipeline.respond("hello"),
    (err: unknown) => {
      assert.ok(err instanceof NepVoiceError);
      assert.equal((err as NepVoiceError).stage, "respond");
      return true;
    },
  );
});

// -- config: AI_ENGINE / NEPVOICE_URL -----------------------------------

test("config: AI_ENGINE defaults to nepvoice; no URL -> local AI still off", () => {
  const config = loadConfig({});
  assert.equal(config.aiEngine, "nepvoice");
  assert.equal(config.nepvoiceUrl, null);
  assert.equal(config.localAiEnabled, false);
});

test("config: AI_ENGINE=gemini selects the Gemini engine", () => {
  const config = loadConfig({ AI_ENGINE: "gemini", GEMINI_API_KEY: "k" });
  assert.equal(config.aiEngine, "gemini");
  assert.equal(config.localAiEnabled, false);
});

test("config: an unknown AI_ENGINE value is a startup error", () => {
  assert.throws(() => loadConfig({ AI_ENGINE: "gpt" }), /Invalid AI_ENGINE value/);
});

test("config: configured NepVoice enables the local pipeline (precedence over the generic slot)", () => {
  const config = loadConfig({ NEPVOICE_URL: "http://127.0.0.1:9100/" });
  assert.equal(config.aiEngine, "nepvoice");
  assert.equal(config.nepvoiceUrl, "http://127.0.0.1:9100"); // trailing slash stripped
  assert.equal(config.localAiEnabled, true);
});

test("config: NEPVOICE_URL alone does nothing when AI_ENGINE=gemini", () => {
  const config = loadConfig({ AI_ENGINE: "gemini", NEPVOICE_URL: "http://127.0.0.1:9100" });
  assert.equal(config.localAiEnabled, false);
});

test("config: live mode with the nepvoice engine requires NEPVOICE_URL, not a Gemini key", () => {
  assert.throws(
    () => loadConfig({ DEVICE_AUTH_SECRET: "s" }, { requireLive: true }),
    /NEPVOICE_URL is required in live mode/,
  );
  const config = loadConfig(
    { DEVICE_AUTH_SECRET: "s", NEPVOICE_URL: "http://127.0.0.1:9100" },
    { requireLive: true },
  );
  assert.equal(config.geminiApiKey, null);
  assert.equal(config.liveMode, true);
});

test("config: live mode with the gemini engine still requires GEMINI_API_KEY", () => {
  assert.throws(
    () => loadConfig({ AI_ENGINE: "gemini", DEVICE_AUTH_SECRET: "s" }, { requireLive: true }),
    /GEMINI_API_KEY is required in live mode/,
  );
});
