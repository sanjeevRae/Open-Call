/**
 * Open-Call server entry point (scaffold).
 *
 * What runs today:
 * - GET /health            -> liveness + honest project status
 * - WS  /device            -> authenticated device channel placeholder.
 *                             Each connection gets its own AudioBridge;
 *                             Phase 1 wires it to a GeminiLiveSession
 *                             and the upstream OpenLine server.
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

export function createServer(config: AppConfig): http.Server {
  const server = http.createServer((req, res) => {
    if (req.method === "GET" && req.url === "/health") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          status: "ok",
          service: "open-call",
          phase: "scaffold (Phase 0 device verification NOT yet done)",
          latencyTargetMs: 2000,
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
      // Phase 1: device PCM (16 kHz) -> GeminiLiveSession.sendAudio();
      // Gemini audio -> bridge.push() -> frames back to the device.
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
    console.log(`open-call listening on :${config.port} (liveMode=${config.liveMode})`);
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
