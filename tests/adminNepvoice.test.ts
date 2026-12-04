import { test } from "node:test";
import assert from "node:assert/strict";
import * as fs from "node:fs";
import * as http from "node:http";
import * as os from "node:os";
import * as path from "node:path";
import { createServer, createCallAiSide, createNepVoiceSide } from "../src/index";
import { loadConfig, type AppConfig } from "../src/config";
import { EngineSettings } from "../src/admin/engineSettings";
import { ModelRouter } from "../src/ai/modelRouter";
import type { HttpNepVoicePipeline } from "../src/ai/nepvoiceClient";
import type { CascadeSession } from "../src/call/cascadeSession";

const SECRET = "test-admin-secret";
const AUTH = { authorization: `Bearer ${SECRET}` };

function tempSettingsPath(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "opencall-settings-"));
  // Nested path on purpose: save() must create the directory.
  return path.join(dir, "data", "engine-settings.json");
}

/** A stub NepVoice service: only /health, answering { ok: true }. */
async function startStubNepVoice(): Promise<{ server: http.Server; base: string }> {
  const server = http.createServer((req, res) => {
    if (req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ ok: true }));
      return;
    }
    res.writeHead(404);
    res.end();
  });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as http.AddressInfo;
  return { server, base: `http://127.0.0.1:${addr.port}` };
}

/** A URL on a port that was just closed — guaranteed unreachable. */
async function closedPortUrl(): Promise<string> {
  const server = http.createServer();
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as http.AddressInfo;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return `http://127.0.0.1:${addr.port}`;
}

async function closeServer(server: http.Server): Promise<void> {
  server.closeAllConnections?.();
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

async function startApp(options: {
  envUrl?: string;
  settings: EngineSettings;
}): Promise<{ server: http.Server; base: string; config: AppConfig }> {
  const env: Record<string, string> = { DEVICE_AUTH_SECRET: SECRET };
  if (options.envUrl) env.NEPVOICE_URL = options.envUrl;
  const config = loadConfig(env);
  const server = createServer(config, { engineSettings: options.settings });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as http.AddressInfo;
  return { server, base: `http://127.0.0.1:${addr.port}`, config };
}

async function postJson(
  base: string,
  route: string,
  body: unknown,
  headers: Record<string, string> = AUTH,
): Promise<Response> {
  return fetch(`${base}${route}`, {
    method: "POST",
    headers: { ...headers, "content-type": "application/json" },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

// ---------------------------------------------------------------------------
// EngineSettings store
// ---------------------------------------------------------------------------

test("EngineSettings: set/get round-trip persists to disk", () => {
  const file = tempSettingsPath();
  const store = new EngineSettings(file);
  assert.equal(store.getNepvoiceUrl(), null);
  store.setNepvoiceUrl("http://127.0.0.1:9100");
  assert.equal(store.getNepvoiceUrl(), "http://127.0.0.1:9100");
  assert.ok(store.getUpdatedAt());

  // A fresh instance over the same file sees the saved value.
  const reopened = new EngineSettings(file);
  assert.equal(reopened.getNepvoiceUrl(), "http://127.0.0.1:9100");
  const onDisk = JSON.parse(fs.readFileSync(file, "utf8")) as { nepvoiceUrl?: unknown };
  assert.equal(onDisk.nepvoiceUrl, "http://127.0.0.1:9100");

  reopened.clearNepvoiceUrl();
  assert.equal(new EngineSettings(file).getNepvoiceUrl(), null);
});

test("EngineSettings: missing or corrupt file means empty settings, never a throw", () => {
  const missing = new EngineSettings(tempSettingsPath());
  assert.equal(missing.getNepvoiceUrl(), null);

  const file = tempSettingsPath();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, "this is not json {{{", "utf8");
  const corrupt = new EngineSettings(file);
  assert.equal(corrupt.getNepvoiceUrl(), null);
  assert.equal(corrupt.getUpdatedAt(), null);

  fs.writeFileSync(file, JSON.stringify({ nepvoiceUrl: 42 }), "utf8");
  assert.equal(new EngineSettings(file).getNepvoiceUrl(), null);
});

test("EngineSettings.effectiveNepvoiceUrl: admin wins over env, env is the fallback", () => {
  const config = loadConfig({ DEVICE_AUTH_SECRET: SECRET, NEPVOICE_URL: "http://env:9100" });
  const store = new EngineSettings(tempSettingsPath());
  assert.deepEqual(store.effectiveNepvoiceUrl(config), { url: "http://env:9100", source: "env" });
  store.setNepvoiceUrl("http://admin:9200");
  assert.deepEqual(store.effectiveNepvoiceUrl(config), {
    url: "http://admin:9200",
    source: "admin",
  });
  store.clearNepvoiceUrl();
  assert.deepEqual(store.effectiveNepvoiceUrl(config), { url: "http://env:9100", source: "env" });

  const bare = loadConfig({ DEVICE_AUTH_SECRET: SECRET });
  assert.deepEqual(store.effectiveNepvoiceUrl(bare), { url: null, source: null });
});

// ---------------------------------------------------------------------------
// Admin endpoints
// ---------------------------------------------------------------------------

test("nepvoice endpoints reject unauthenticated requests with 401", async () => {
  const settings = new EngineSettings(tempSettingsPath());
  const { server, base } = await startApp({ settings });
  try {
    assert.equal((await fetch(`${base}/api/admin/nepvoice`)).status, 401);
    assert.equal((await postJson(base, "/api/admin/nepvoice/connect", { url: "http://x:1" }, {})).status, 401);
    assert.equal((await postJson(base, "/api/admin/nepvoice/disconnect", {}, {})).status, 401);
  } finally {
    await closeServer(server);
  }
});

test("GET /api/admin/nepvoice reports not-configured when nothing is set", async () => {
  const settings = new EngineSettings(tempSettingsPath());
  const { server, base } = await startApp({ settings });
  try {
    const res = await fetch(`${base}/api/admin/nepvoice`, { headers: AUTH });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.engine, "nepvoice");
    assert.equal(body.effectiveUrl, null);
    assert.equal(body.source, null);
    assert.equal(body.status, "not-configured");
    assert.equal(body.lastCheckedAt, null);
    assert.equal(body.probeMs, null);
  } finally {
    await closeServer(server);
  }
});

test("connect: a healthy NepVoice service is probed, saved, and reported connected", async () => {
  const stub = await startStubNepVoice();
  const settings = new EngineSettings(tempSettingsPath());
  const { server, base } = await startApp({ settings });
  try {
    const res = await postJson(base, "/api/admin/nepvoice/connect", { url: `${stub.base}/` });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.status, "connected");
    assert.equal(body.source, "admin");
    assert.equal(body.effectiveUrl, stub.base); // trailing slash stripped
    assert.equal(typeof body.probeMs, "number");
    assert.ok(body.lastCheckedAt);

    // Persisted: a fresh store over the same file sees it.
    assert.equal(new EngineSettings(settings.path).getNepvoiceUrl(), stub.base);

    const status = (await (
      await fetch(`${base}/api/admin/nepvoice`, { headers: AUTH })
    ).json()) as any;
    assert.equal(status.status, "connected");
    assert.equal(status.source, "admin");
    assert.equal(status.effectiveUrl, stub.base);
  } finally {
    await closeServer(server);
    await closeServer(stub.server);
  }
});

test("connect: an unreachable service gets 502 and nothing is saved", async () => {
  const dead = await closedPortUrl();
  const settings = new EngineSettings(tempSettingsPath());
  const { server, base } = await startApp({ settings });
  try {
    const res = await postJson(base, "/api/admin/nepvoice/connect", { url: dead });
    assert.equal(res.status, 502);
    const body = (await res.json()) as any;
    assert.equal(typeof body.error, "string");
    assert.ok(body.error.length > 0);
    assert.equal(settings.getNepvoiceUrl(), null);

    const status = (await (
      await fetch(`${base}/api/admin/nepvoice`, { headers: AUTH })
    ).json()) as any;
    assert.equal(status.status, "not-configured");
  } finally {
    await closeServer(server);
  }
});

test("connect: bad input gets 400 (bad URL, wrong scheme, invalid JSON, missing url)", async () => {
  const settings = new EngineSettings(tempSettingsPath());
  const { server, base } = await startApp({ settings });
  try {
    assert.equal((await postJson(base, "/api/admin/nepvoice/connect", { url: "not-a-url" })).status, 400);
    assert.equal(
      (await postJson(base, "/api/admin/nepvoice/connect", { url: "ftp://example.com" })).status,
      400,
    );
    assert.equal((await postJson(base, "/api/admin/nepvoice/connect", {})).status, 400);
    assert.equal((await postJson(base, "/api/admin/nepvoice/connect", "{not json")).status, 400);
    assert.equal(settings.getNepvoiceUrl(), null);
  } finally {
    await closeServer(server);
  }
});

test("disconnect clears the admin URL and falls back to the .env URL", async () => {
  const envStub = await startStubNepVoice();
  const adminStub = await startStubNepVoice();
  const settings = new EngineSettings(tempSettingsPath());
  const { server, base } = await startApp({ envUrl: envStub.base, settings });
  try {
    // .env URL is effective before any admin connection.
    let status = (await (
      await fetch(`${base}/api/admin/nepvoice`, { headers: AUTH })
    ).json()) as any;
    assert.equal(status.source, "env");
    assert.equal(status.status, "connected");
    assert.equal(status.effectiveUrl, envStub.base);

    // Admin connects a different service: it wins.
    const connected = await postJson(base, "/api/admin/nepvoice/connect", { url: adminStub.base });
    assert.equal(connected.status, 200);

    // Disconnect: admin setting gone, .env takes over again.
    const res = await postJson(base, "/api/admin/nepvoice/disconnect", {});
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.source, "env");
    assert.equal(body.status, "connected");
    assert.equal(body.effectiveUrl, envStub.base);
    assert.equal(settings.getNepvoiceUrl(), null);
  } finally {
    await closeServer(server);
    await closeServer(envStub.server);
    await closeServer(adminStub.server);
  }
});

test("GET /admin dashboard includes the NepVoice AI section", async () => {
  const settings = new EngineSettings(tempSettingsPath());
  const { server, base } = await startApp({ settings });
  try {
    const res = await fetch(`${base}/admin`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(html.includes("NepVoice AI"), "dashboard missing NepVoice AI section");
    assert.ok(html.includes("/api/admin/nepvoice"), "dashboard does not call the nepvoice API");
  } finally {
    await closeServer(server);
  }
});

// ---------------------------------------------------------------------------
// Runtime effect: factories resolve the admin URL at call time
// ---------------------------------------------------------------------------

test("factories use the admin-connected URL over the .env URL", async () => {
  const envStub = await startStubNepVoice();
  const adminStub = await startStubNepVoice();
  try {
    const config = loadConfig({ DEVICE_AUTH_SECRET: SECRET, NEPVOICE_URL: envStub.base });
    const settings = new EngineSettings(tempSettingsPath());
    settings.setNepvoiceUrl(adminStub.base);

    const pipelineUrl = (session: CascadeSession | null): string | null => {
      if (!session) return null;
      const pipeline = (
        session as unknown as { pipeline: HttpNepVoicePipeline }
      ).pipeline;
      return pipeline.baseUrl;
    };

    const viaNepVoice = createNepVoiceSide(config, "call-admin", null, settings);
    assert.ok(viaNepVoice);
    assert.equal(pipelineUrl(viaNepVoice), adminStub.base);
    viaNepVoice.close();

    const viaCallAi = createCallAiSide(config, new ModelRouter(), "call-admin", null, {}, settings);
    assert.ok(viaCallAi);
    assert.equal(pipelineUrl(viaCallAi as CascadeSession), adminStub.base);
    (viaCallAi as CascadeSession).close();

    // Without settings, the .env URL applies — the pre-existing behaviour.
    const viaEnv = createNepVoiceSide(config, "call-env", null);
    assert.ok(viaEnv);
    assert.equal(pipelineUrl(viaEnv), envStub.base);
    viaEnv.close();
  } finally {
    await closeServer(envStub.server);
    await closeServer(adminStub.server);
  }
});
