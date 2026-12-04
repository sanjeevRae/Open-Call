/**
 * Open-Call server entry point (scaffold).
 *
 * What runs today:
 * - GET /health            -> liveness + honest project status
 * - GET /admin             -> admin dashboard shell (vanilla JS, no build step)
 * - GET /api/admin/*       -> bearer-authenticated JSON: models/quotas,
 *                             customers, analytics, live calls
 * - WS  /device            -> authenticated device channel placeholder.
 *                             Each connection gets its own AudioBridge;
 *                             Phase 1 wires it to the call's AI side
 *                             (NepVoice cascade by default, Gemini
 *                             Live when AI_ENGINE=gemini) and the
 *                             upstream OpenLine server.
 *
 * Fail-closed: when DEVICE_AUTH_SECRET is configured, unauthenticated
 * device connections are rejected. In live mode (REQUIRE_LIVE=1) the
 * full config check runs and missing secrets abort startup.
 */

import * as http from "node:http";
import { WebSocketServer } from "ws";
import { loadConfig, type AppConfig } from "./config";
import { checkBearerToken } from "./security/auth";
import { AudioBridge } from "./audio/audioBridge";
import { LatencyTracker } from "./latency/tracker";
import { logger } from "./log";
import { ModelRouter } from "./ai/modelRouter";
import {
  createRoutedGeminiSide,
  type GeminiSessionBaseOptions,
  type RoutedGeminiSession,
} from "./gemini/routedSession";
import { CustomerStore } from "./memory/customerStore";
import { ActiveCallRegistry, sharedCallRegistry } from "./call/registry";
import { DASHBOARD_HTML } from "./admin/dashboard";
import { HttpNepVoicePipeline } from "./ai/nepvoiceClient";
import { CascadeSession } from "./call/cascadeSession";
import type { GeminiSide } from "./call/orchestrator";
import type { KnowledgeBase } from "./kb/knowledgeBase";

/** Shared tracker: orchestrators record into this instance so /health can report live stats. */
export const sharedLatencyTracker = new LatencyTracker();

export interface HealthLatency {
  turns: number;
  medianMs: number;
  p95Ms: number;
  maxMs: number;
  breaches: number;
}

/** The latency block served by /health. Exported for unit tests. */
export function healthLatencyShape(tracker: LatencyTracker): HealthLatency {
  const stats = tracker.getStats();
  return {
    turns: stats.count,
    medianMs: Math.round(stats.medianMs),
    p95Ms: Math.round(stats.p95Ms),
    maxMs: Math.round(stats.maxMs),
    breaches: tracker.breachCount(),
  };
}

export interface AdminDeps {
  router: ModelRouter;
  customers: CustomerStore;
  registry: ActiveCallRegistry;
}

/**
 * INTEGRATION POINT (Phase 1 live wiring): build the Gemini side for
 * one live call. The returned RoutedGeminiSession is already started
 * on the router's pick for the call and fails over mid-call on quota
 * (429) / disconnect — 3.8 Live -> 3.1 Flash Live Preview -> 2.5
 * Native Audio Preview -> safe fallback — all on the SAME
 * GEMINI_API_KEY (a free AI Studio key works for testing; switch to
 * a paid key before real customer calls). Returns null when no API
 * key is configured, so callers must safe-fallback instead of
 * inventing a session.
 *
 * Voice: the config's voice settings flow into every session the
 * router creates — VOICE_NAME picks a prebuilt voice (default
 * "Leda"). A loaded VOICE_SAMPLE_PATH recording (config.voiceSample)
 * is only SENT as a replicated voice when VOICE_REPLICATION=on:
 * the Gemini Developer API silently ignores replicated voices on
 * Live, so on the AI Studio key the prebuilt voice is used and the
 * sample stays ready for a future Vertex move (docs/VOICE-PLAN.md).
 * Per-call sessionOptions win over the config values when both are
 * given.
 *
 * The /device handler below constructs one of these per call (with
 * the shared admin router) and hands it to CallOrchestrator as its
 * GeminiSide once Phase 0 device verification lands.
 */
let voiceGateNoticeLogged = false;

export function createLiveGeminiSide(
  config: AppConfig,
  router: ModelRouter,
  callId: string,
  sessionOptions: Omit<GeminiSessionBaseOptions, "apiKey"> = {},
): RoutedGeminiSession | null {
  if (!config.geminiApiKey) return null;
  const merged: GeminiSessionBaseOptions = { ...sessionOptions, apiKey: config.geminiApiKey };
  if (merged.voiceName === undefined && config.voiceName) merged.voiceName = config.voiceName;
  if (merged.voiceSample === undefined && config.voiceSample) merged.voiceSample = config.voiceSample;
  if (merged.voiceReplicationEnabled === undefined) {
    merged.voiceReplicationEnabled = config.voiceReplicationEnabled;
  }
  if (config.voiceSample && !merged.voiceReplicationEnabled && !voiceGateNoticeLogged) {
    voiceGateNoticeLogged = true;
    logger.warn("voice_replication_off", {
      message:
        "Custom voice sample loaded but VOICE_REPLICATION is off, so the prebuilt voice will be used (the Gemini Developer API ignores replicated voices on Live — see docs/VOICE-PLAN.md).",
    });
  }
  return createRoutedGeminiSide({
    router,
    callId,
    sessionOptions: merged,
  });
}

/**
 * Build the NepVoice side for one live call (the PRIMARY engine
 * since the 2026-12-04 decision): a CascadeSession over an
 * HttpNepVoicePipeline pointed at the owner's self-hosted NepVoice
 * service (NEPVOICE_URL; contract in docs/NEPVOICE-INTEGRATION.md).
 * The session plugs into CallOrchestrator through the same
 * GeminiSide shape the Gemini adapter uses. Returns null when the
 * engine is not nepvoice or no URL is configured, so callers must
 * safe-fallback instead of inventing a session.
 */
export function createNepVoiceSide(
  config: AppConfig,
  callId: string,
  kb?: KnowledgeBase | null,
): CascadeSession | null {
  if (config.aiEngine !== "nepvoice" || !config.nepvoiceUrl) return null;
  const pipeline = new HttpNepVoicePipeline({ baseUrl: config.nepvoiceUrl });
  return new CascadeSession({ pipeline, kb: kb ?? null, callId });
}

/**
 * Build the AI side for one live call, chosen by config.aiEngine:
 * NepVoice (primary) when AI_ENGINE=nepvoice, the model-routed
 * Gemini session when AI_ENGINE=gemini. Returns null when the
 * selected engine is not configured.
 */
export function createCallAiSide(
  config: AppConfig,
  router: ModelRouter,
  callId: string,
  kb?: KnowledgeBase | null,
  sessionOptions: Omit<GeminiSessionBaseOptions, "apiKey"> = {},
): GeminiSide | null {
  if (config.aiEngine === "nepvoice") {
    return createNepVoiceSide(config, callId, kb);
  }
  return createLiveGeminiSide(config, router, callId, sessionOptions);
}

/** Default admin dependencies (in-memory customer store; owner wires a file path for persistence). */
export function defaultAdminDeps(config: AppConfig): AdminDeps {
  return {
    router: new ModelRouter({ localAiEnabled: config.localAiEnabled }),
    customers: new CustomerStore(":memory:"),
    registry: sharedCallRegistry,
  };
}

export function createServer(
  config: AppConfig,
  options: { tracker?: LatencyTracker; admin?: AdminDeps } = {},
): http.Server {
  const tracker = options.tracker ?? sharedLatencyTracker;
  const admin = options.admin ?? defaultAdminDeps(config);
  const startedAtMs = Date.now();

  const requireAdminAuth = (req: http.IncomingMessage, res: http.ServerResponse): boolean => {
    const header = req.headers.authorization;
    if (!checkBearerToken(Array.isArray(header) ? header[0] : header, config.deviceAuthSecret)) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return false;
    }
    return true;
  };

  const sendJson = (res: http.ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const server = http.createServer((req, res) => {
    const pathname = new URL(req.url ?? "/", "http://localhost").pathname;

    // Admin dashboard shell (no data in the page; the APIs below are
    // the authenticated contract).
    if (req.method === "GET" && pathname === "/admin") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(DASHBOARD_HTML);
      return;
    }

    if (req.method === "GET" && pathname === "/api/admin/models") {
      if (!requireAdminAuth(req, res)) return;
      sendJson(res, 200, {
        models: admin.router.getStatus(),
        asyncModels: admin.router.getAsyncModels(),
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/admin/customers") {
      if (!requireAdminAuth(req, res)) return;
      sendJson(res, 200, { customers: admin.customers.listProfiles() });
      return;
    }

    if (req.method === "GET" && pathname === "/api/admin/analytics") {
      if (!requireAdminAuth(req, res)) return;
      const stats = tracker.getStats();
      sendJson(res, 200, {
        latency: healthLatencyShape(tracker),
        turns: stats.count,
        medianMs: Math.round(stats.medianMs),
        p95Ms: Math.round(stats.p95Ms),
        maxMs: Math.round(stats.maxMs),
        breaches: tracker.breachCount(),
        withinBudgetPct: Math.round(stats.withinBudgetPct),
      });
      return;
    }

    if (req.method === "GET" && pathname === "/api/admin/live-calls") {
      if (!requireAdminAuth(req, res)) return;
      sendJson(res, 200, { calls: admin.registry.list() });
      return;
    }

    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          service: "open-call",
          phase: "code complete (Phase 0 device verification is the owner's gate, NOT yet done)",
          latencyTargetMs: 2000,
          latency: healthLatencyShape(tracker),
          uptimeSec: Math.floor((Date.now() - startedAtMs) / 1000),
          timestamp: new Date().toISOString(),
        }),
      );
      return;
    }
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not found" }));
  });

  const wss = new WebSocketServer({ noServer: true });

  server.on("upgrade", (req, socket, head) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname !== "/device") {
      socket.destroy();
      return;
    }
    // Authenticate before upgrading. If a secret is configured it is
    // mandatory; in production/live mode loadConfig already enforced
    // that one exists.
    if (config.deviceAuthSecret) {
      const header = req.headers.authorization;
      if (!checkBearerToken(Array.isArray(header) ? header[0] : header, config.deviceAuthSecret)) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws) => {
    // One bridge per device connection: Gemini 24 kHz out -> OpenLine 16 kHz.
    const bridge = new AudioBridge();
    void bridge;
    ws.on("message", () => {
      // Phase 1: device PCM (16 kHz) -> aiSide.sendAudio();
      // AI audio -> bridge.push() -> frames back to the device.
      // The AI side for the call is built by createCallAiSide()
      // above — a CascadeSession over the NepVoice service when
      // AI_ENGINE=nepvoice (the primary engine), or the model-routed
      // Gemini session when AI_ENGINE=gemini — and handed to
      // CallOrchestrator as its GeminiSide; the per-message pump
      // lands with Phase 0.
      // Intentionally a no-op placeholder in the scaffold.
    });
    ws.on("error", () => ws.close());
  });

  return server;
}

export function main(): http.Server {
  const requireLive = process.env.REQUIRE_LIVE === "1";
  const config = loadConfig(process.env, { requireLive });
  const server = createServer(config);
  server.listen(config.port, () => {
    logger.info("server_listening", { port: config.port, liveMode: config.liveMode });
  });

  const shutdown = (signal: string) => {
    console.log(`received ${signal}, shutting down`);
    server.close(() => process.exit(0));
    // Do not hang forever on open sockets.
    setTimeout(() => process.exit(0), 5000).unref();
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  return server;
}

if (require.main === module) {
  main();
}
