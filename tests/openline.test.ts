import { test } from "node:test";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { OpenLineClient, OpenLineHttpError, type FetchImpl } from "../src/openline/client";
import { CallGuard } from "../src/security/callGuard";
import { computeWebhookSignature } from "../src/security/auth";

function okJson(body: unknown) {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

test("placeCall succeeds with bearer auth and stream url", async () => {
  let seenUrl = "";
  let seenInit: Record<string, unknown> = {};
  const fetchImpl: FetchImpl = async (url, init) => {
    seenUrl = url;
    seenInit = init;
    return okJson({ id: "call-1" });
  };
  const client = new OpenLineClient({ baseUrl: "http://ol.test/", apiKey: "k", fetchImpl });
  const res = (await client.placeCall({ deviceId: "dev1", to: "+9779810000000", streamUrl: "wss://x/stream" })) as any;
  assert.equal(res.id, "call-1");
  assert.equal(seenUrl, "http://ol.test/v1/calls");
  const headers = seenInit.headers as Record<string, string>;
  assert.equal(headers.authorization, "Bearer k");
  const body = JSON.parse(String(seenInit.body));
  assert.equal(body.deviceId, "dev1");
  assert.equal(body.stream.url, "wss://x/stream");
});

test("HTTP error is thrown and never retried", async () => {
  let calls = 0;
  const fetchImpl: FetchImpl = async () => {
    calls++;
    return { ok: false, status: 403, json: async () => ({}), text: async () => "forbidden" };
  };
  const client = new OpenLineClient({ baseUrl: "http://ol.test", apiKey: "k", fetchImpl });
  await assert.rejects(
    () => client.placeCall({ deviceId: "d", to: "+9779810000000" }),
    (err: unknown) => err instanceof OpenLineHttpError && err.status === 403,
  );
  assert.equal(calls, 1);
});

test("network error is retried exactly once", async () => {
  let calls = 0;
  const bodies: any[] = [];
  const fetchImpl: FetchImpl = async (_url, init) => {
    calls++;
    bodies.push(JSON.parse(String(init.body)));
    if (calls === 1) throw new TypeError("fetch failed");
    return okJson({ id: "call-2" });
  };
  const client = new OpenLineClient({ baseUrl: "http://ol.test", apiKey: "k", fetchImpl });
  const res = (await client.placeCall({ deviceId: "d", to: "+9779810000000" })) as any;
  assert.equal(res.id, "call-2");
  assert.equal(calls, 2);
  // The retry re-sends the same body, including the same stable
  // metadata.requestId, so a lost-response duplicate is reconcilable.
  assert.ok(bodies[0].metadata.requestId, "requestId present on first attempt");
  assert.equal(bodies[1].metadata.requestId, bodies[0].metadata.requestId);

  // And a persistent network error surfaces after the single retry.
  let calls2 = 0;
  const failing: FetchImpl = async () => {
    calls2++;
    throw new TypeError("fetch failed");
  };
  const client2 = new OpenLineClient({ baseUrl: "http://ol.test", apiKey: "k", fetchImpl: failing });
  await assert.rejects(() => client2.placeCall({ deviceId: "d", to: "+9779810000000" }), TypeError);
  assert.equal(calls2, 2);
});

test("verifyWebhook accepts valid and rejects invalid signatures", () => {
  const secret = "whsec";
  const client = new OpenLineClient({
    baseUrl: "http://ol.test",
    apiKey: "k",
    webhookSecret: secret,
    fetchImpl: async () => okJson({}),
  });
  const body = JSON.stringify({ event: "call.ended" });
  const sig = computeWebhookSignature(body, secret);
  assert.equal(client.verifyWebhook(body, sig), true);
  assert.equal(client.verifyWebhook(body, `sha256=${sig}`), true);
  assert.equal(client.verifyWebhook(body, "0".repeat(64)), false);
  assert.equal(client.verifyWebhook(body + "x", sig), false);
  assert.equal(client.verifyWebhook(body, null), false);
});

class FakeSocket extends EventEmitter {
  sent: unknown[] = [];
  send(data: Buffer | string) {
    this.sent.push(data);
  }
  close() {}
}

test("connectStream passes binary audio through and parses control events", async () => {
  const socket = new FakeSocket();
  const client = new OpenLineClient({
    baseUrl: "http://ol.test",
    apiKey: "k",
    fetchImpl: async () => okJson({}),
    wsFactory: () => socket as never,
  });
  const stream = client.connectStream("call-1", "ws://ol.test/stream");
  const audio: Buffer[] = [];
  const events: string[] = [];
  stream.on("audio", (f: Buffer) => audio.push(f));
  stream.on("ringing", () => events.push("ringing"));
  stream.on("answered", () => events.push("answered"));

  const pcm = Buffer.alloc(640, 7);
  socket.emit("message", pcm);
  socket.emit("message", JSON.stringify({ type: "ringing" }));
  socket.emit("message", JSON.stringify({ type: "answered" }));

  assert.equal(audio.length, 1);
  assert.deepEqual(audio[0], pcm);
  assert.deepEqual(events, ["ringing", "answered"]);

  stream.send(Buffer.alloc(640));
  assert.equal(socket.sent.length, 1);
});

test("placeGuardedCall: blocked number never reaches fetch, allowed number is recorded", async () => {
  let calls = 0;
  const fetchImpl: FetchImpl = async () => {
    calls++;
    return okJson({ id: "c" });
  };
  const client = new OpenLineClient({ baseUrl: "http://ol.test", apiKey: "k", fetchImpl });
  const guard = new CallGuard({ allowlist: ["+9779811111111"], dailyCap: 10 });

  const blocked = await client.placeGuardedCall(guard, { deviceId: "d", to: "+9779899999999" });
  assert.deepEqual(blocked, { placed: false, reason: "not-allowlisted" });
  assert.equal(calls, 0, "fetch must not be called for a blocked number");
  assert.equal(guard.callsToday(), 0);

  const placed = await client.placeGuardedCall(guard, { deviceId: "d", to: "+9779811111111" });
  assert.equal(placed.placed, true);
  assert.equal(calls, 1);
  assert.equal(guard.callsToday(), 1);
});
