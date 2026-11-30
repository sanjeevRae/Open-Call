import { test } from "node:test";
import assert from "node:assert/strict";
import type * as http from "node:http";
import { createServer, type AdminDeps } from "../src/index";
import { loadConfig } from "../src/config";
import { LatencyTracker } from "../src/latency/tracker";
import { ModelRouter } from "../src/ai/modelRouter";
import { CustomerStore } from "../src/memory/customerStore";
import { ActiveCallRegistry } from "../src/call/registry";

const SECRET = "test-admin-secret";
const AUTH = { authorization: `Bearer ${SECRET}` };

function makeAdminDeps(): AdminDeps {
  const customers = new CustomerStore(":memory:");
  customers.upsertProfile({ phone: "+9779812345621", name: "Dash Customer" });
  const registry = new ActiveCallRegistry();
  registry.register({ callId: "call-live-1", phone: "+9779812345621", state: "active", modelId: "gemini-3.8-live", direction: "inbound" });
  return { router: new ModelRouter(), customers, registry };
}

async function startServer(): Promise<{ server: http.Server; base: string }> {
  const tracker = new LatencyTracker();
  tracker.recordLatency(600);
  tracker.recordLatency(2400);
  const config = loadConfig({ DEVICE_AUTH_SECRET: SECRET });
  const server = createServer(config, { tracker, admin: makeAdminDeps() });
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address();
  assert.ok(addr && typeof addr === "object");
  return { server, base: `http://127.0.0.1:${addr.port}` };
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve) => server.close(() => resolve()));
}

const ADMIN_APIS = ["/api/admin/models", "/api/admin/customers", "/api/admin/analytics", "/api/admin/live-calls"];

test("admin APIs reject unauthenticated requests with 401", async () => {
  const { server, base } = await startServer();
  try {
    for (const route of ADMIN_APIS) {
      const res = await fetch(`${base}${route}`);
      assert.equal(res.status, 401, `${route} without token`);
      const wrong = await fetch(`${base}${route}`, { headers: { authorization: "Bearer wrong-token" } });
      assert.equal(wrong.status, 401, `${route} with wrong token`);
    }
  } finally {
    await closeServer(server);
  }
});

test("GET /api/admin/models returns router status with the token", async () => {
  const { server, base } = await startServer();
  try {
    const res = await fetch(`${base}/api/admin/models`, { headers: AUTH });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.models[0].id, "gemini-3.8-live");
    assert.equal(body.models[0].role, "primary");
    assert.equal(body.models[0].available, true);
    assert.equal(body.models.length, 4);
    assert.equal(body.asyncModels.length, 2);
  } finally {
    await closeServer(server);
  }
});

test("GET /api/admin/customers returns stored profiles with the token", async () => {
  const { server, base } = await startServer();
  try {
    const res = await fetch(`${base}/api/admin/customers`, { headers: AUTH });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.customers.length, 1);
    assert.equal(body.customers[0].name, "Dash Customer");
    assert.ok(Array.isArray(body.customers[0].callHistory));
  } finally {
    await closeServer(server);
  }
});

test("GET /api/admin/analytics returns latency stats with the token", async () => {
  const { server, base } = await startServer();
  try {
    const res = await fetch(`${base}/api/admin/analytics`, { headers: AUTH });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.turns, 2);
    assert.equal(body.medianMs, 600);
    assert.equal(body.p95Ms, 2400);
    assert.equal(body.maxMs, 2400);
    assert.equal(body.breaches, 1);
  } finally {
    await closeServer(server);
  }
});

test("GET /api/admin/live-calls returns the registry with the token", async () => {
  const { server, base } = await startServer();
  try {
    const res = await fetch(`${base}/api/admin/live-calls`, { headers: AUTH });
    assert.equal(res.status, 200);
    const body = (await res.json()) as any;
    assert.equal(body.calls.length, 1);
    assert.equal(body.calls[0].callId, "call-live-1");
    assert.equal(body.calls[0].state, "active");
    assert.equal(body.calls[0].modelId, "gemini-3.8-live");
  } finally {
    await closeServer(server);
  }
});

test("GET /admin serves the dashboard with all four sections", async () => {
  const { server, base } = await startServer();
  try {
    const res = await fetch(`${base}/admin`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-type") ?? "", /text\/html/);
    const html = await res.text();
    for (const title of ["Live Calls", "Call Analytics", "Customer Management", "AI Models / Quotas / Settings"]) {
      assert.ok(html.includes(title), `dashboard missing section: ${title}`);
    }
  } finally {
    await closeServer(server);
  }
});
