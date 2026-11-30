/**
 * OpenLineClient — talks to the upstream OpenLine server
 * (github.com/manohar-k-reddy/openline, MIT).
 *
 * REST: bearer-authenticated. POST /v1/calls places a call.
 * NOTE on paths: upstream documents POST /v1/calls; the per-call
 * action paths below default to /v1/calls/:id/answer and
 * /v1/calls/:id/hangup and are configurable via options. The
 * ChatGPT Thinking round-2 review independently confirms these
 * exact action routes from the upstream docs, but they have not
 * been exercised against a live OpenLine server — verify them in
 * docs/PHASE0-TEST.md before live use.
 *
 * Retry policy: exactly ONE retry on a network error (fetch threw).
 * An HTTP error response is never retried — it is a decision by the
 * server, and retrying could place a duplicate call.
 *
 * Media stream: connectStream() returns an EventEmitter. Binary WS
 * frames are PCM audio (16 kHz) and are re-emitted as 'audio'
 * (Buffer). Text frames are JSON control messages and are re-emitted
 * as typed events: 'ringing' | 'answered' | 'ended' | 'error'.
 */

import { EventEmitter } from "node:events";
import { randomUUID } from "node:crypto";
import { WebSocket } from "ws";
import { verifyWebhookSignature } from "../security/auth";
import type { CallGuard } from "../security/callGuard";

/** Minimal fetch surface (satisfied by global fetch). */
export type FetchImpl = (
  url: string,
  init: Record<string, unknown>,
) => Promise<{
  ok: boolean;
  status: number;
  json: () => Promise<unknown>;
  text: () => Promise<string>;
}>;

/** Minimal WebSocket surface (satisfied by `ws`). */
export interface StreamSocket {
  send(data: Buffer | string): void;
  close(): void;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

export type WsFactory = (url: string) => StreamSocket;

const defaultWsFactory: WsFactory = (url) =>
  new WebSocket(url) as unknown as StreamSocket;

export class OpenLineHttpError extends Error {
  constructor(
    readonly status: number,
    readonly body: string,
  ) {
    super(`OpenLine request failed: HTTP ${status} ${body.slice(0, 200)}`);
    this.name = "OpenLineHttpError";
  }
}

export interface OpenLineClientOptions {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: FetchImpl;
  wsFactory?: WsFactory;
  /** Secret for verifyWebhook(); can also be passed per call. */
  webhookSecret?: string;
  /** Per-call action path templates, `:id` is replaced with the call id. */
  answerPath?: string;
  hangupPath?: string;
  timeoutMs?: number;
}

export interface PlaceCallArgs {
  deviceId: string;
  to: string;
  streamUrl?: string;
  /**
   * Stable idempotency/reconciliation id for this call attempt. Sent
   * as metadata.requestId; generated when not supplied. The single
   * network retry re-sends the SAME body, so the id is identical
   * across both attempts — if OpenLine accepted the first POST but
   * the response was lost, the duplicate can be reconciled by this
   * id. (ChatGPT round-2 review point: upstream documents no
   * idempotency guarantee for call creation, so the id identifies
   * duplicates; it cannot by itself prevent them.)
   */
  requestId?: string;
}

export type GuardedPlaceResult =
  | { placed: true; call: unknown }
  | { placed: false; reason: string };

const defaultFetch: FetchImpl = (url, init) =>
  fetch(url, init as RequestInit) as unknown as ReturnType<FetchImpl>;

export class OpenLineStream extends EventEmitter {
  constructor(private readonly socket: StreamSocket) {
    super();
    socket.on("message", (data: unknown) => {
      if (Buffer.isBuffer(data)) {
        this.emit("audio", data);
        return;
      }
      if (data instanceof ArrayBuffer) {
        this.emit("audio", Buffer.from(data));
        return;
      }
      // Text frame: JSON control message, or raw audio encoded by peer.
      const text = String(data);
      try {
        const msg = JSON.parse(text) as Record<string, unknown>;
        const type = String(msg.type ?? msg.event ?? "");
        if (type === "ringing" || type === "answered" || type === "ended" || type === "error") {
          this.emit(type, msg);
        } else {
          this.emit("control", msg);
        }
      } catch {
        this.emit("error", new Error(`Unparseable control message: ${text.slice(0, 100)}`));
      }
    });
    socket.on("error", (err: unknown) => {
      this.emit("error", err instanceof Error ? err : new Error(String(err)));
    });
    socket.on("close", () => this.emit("close"));
  }

  /** Send one 16 kHz PCM frame (or control string) to the phone side. */
  send(frame: Buffer | string): void {
    this.socket.send(frame);
  }

  close(): void {
    this.socket.close();
  }
}

export class OpenLineClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly fetchImpl: FetchImpl;
  private readonly wsFactory: WsFactory;
  private readonly webhookSecret?: string;
  private readonly answerPath: string;
  private readonly hangupPath: string;
  private readonly timeoutMs: number;

  constructor(options: OpenLineClientOptions) {
    if (!options.baseUrl) throw new Error("OpenLineClient requires baseUrl");
    if (!options.apiKey) throw new Error("OpenLineClient requires apiKey (server environment only)");
    this.baseUrl = options.baseUrl.replace(/\/+$/, "");
    this.apiKey = options.apiKey;
    this.fetchImpl = options.fetchImpl ?? defaultFetch;
    this.wsFactory = options.wsFactory ?? defaultWsFactory;
    this.webhookSecret = options.webhookSecret;
    this.answerPath = options.answerPath ?? "/v1/calls/:id/answer";
    this.hangupPath = options.hangupPath ?? "/v1/calls/:id/hangup";
    this.timeoutMs = options.timeoutMs ?? 10_000;
  }

  private async request(path: string, body: Record<string, unknown>): Promise<unknown> {
    const url = `${this.baseUrl}${path}`;
    let lastError: unknown = null;
    // Attempt 0 + exactly one retry, and only when fetch itself threw
    // (network error / timeout). HTTP responses are returned/thrown
    // immediately and never retried.
    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const res = await this.fetchImpl(url, {
          method: "POST",
          headers: {
            authorization: `Bearer ${this.apiKey}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
          signal: controller.signal,
        });
        if (!res.ok) {
          throw new OpenLineHttpError(res.status, await res.text().catch(() => ""));
        }
        return await res.json().catch(() => ({}));
      } catch (err) {
        if (err instanceof OpenLineHttpError) throw err; // never retry HTTP errors
        lastError = err;
        if (attempt === 1) throw err;
      } finally {
        clearTimeout(timer);
      }
    }
    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  /** Place an outbound call. POST /v1/calls with bearer auth. */
  async placeCall(args: PlaceCallArgs): Promise<unknown> {
    const body: Record<string, unknown> = { deviceId: args.deviceId, to: args.to };
    if (args.streamUrl) body.stream = { url: args.streamUrl };
    body.metadata = { requestId: args.requestId ?? randomUUID() };
    return this.request("/v1/calls", body);
  }

  /**
   * Guarded outbound call: CallGuard.check() runs BEFORE dialling and
   * record() only after a successful place. A blocked number never
   * reaches the network (asserted in tests/openline.test.ts).
   */
  async placeGuardedCall(guard: CallGuard, args: PlaceCallArgs): Promise<GuardedPlaceResult> {
    const verdict = guard.check(args.to);
    if (!verdict.allowed) return { placed: false, reason: verdict.reason };
    const call = await this.placeCall(args);
    guard.record(args.to);
    return { placed: true, call };
  }

  async answerCall(callId: string): Promise<unknown> {
    return this.request(this.answerPath.replace(":id", encodeURIComponent(callId)), {});
  }

  async hangupCall(callId: string): Promise<unknown> {
    return this.request(this.hangupPath.replace(":id", encodeURIComponent(callId)), {});
  }

  /** Open the media stream for a call. Emits 'audio' (Buffer, 16 kHz PCM) + control events. */
  connectStream(callId: string, url?: string): OpenLineStream {
    const streamUrl =
      url ?? `${this.baseUrl.replace(/^http/, "ws")}/v1/calls/${encodeURIComponent(callId)}/stream`;
    return new OpenLineStream(this.wsFactory(streamUrl));
  }

  /** Verify an OpenLine webhook signature (HMAC-SHA256, timing-safe). */
  verifyWebhook(rawBody: string | Buffer, signature: string | null | undefined, secret?: string): boolean {
    return verifyWebhookSignature(rawBody, signature, secret ?? this.webhookSecret);
  }
}
