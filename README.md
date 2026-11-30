# Open-Call

An AI voice call agent that speaks to customers on **real mobile SIM calls**
(Nepal NTC / Ncell), built on:

- an Android phone running the upstream **OpenLine** app (default dialer,
  no root) which bridges cellular call audio to a server,
- this Node.js / TypeScript server, and
- **Gemini Live** (`gemini-3.8-live`) doing direct audio-to-audio —
  no separate speech-to-text → LLM → text-to-speech chain.

## Honest status — read this first

- **Phase 0 (device verification) is NOT done yet.** OpenLine upstream
  has only been tested by its author on one device (Vivo V40, Android 16).
  Until two-way SIM audio is proven on *our* exact phone, on both NTC
  and Ncell, this project is a scaffold, not a working phone agent.
- **≤ 2 seconds is a target, not a guarantee.** The requirement is:
  first audible AI response ≤ 2 s after the customer stops speaking,
  with an engineering budget of 1.0–1.75 s. Zero delay is physically
  impossible. Latency is *measured per turn* (`src/latency/tracker.ts`)
  so claims are checked, not asserted.
- **No production use yet.** Nepal launch requires an AI-disclosure +
  consent opening line (already wired into the system instruction) and
  a legal review — see `docs/PLAN.md` Phase 3.

## Architecture

```
 Customer ──SIM call (NTC/Ncell)──▶ Android phone (OpenLine app)
                                          │  call audio, WSS + Bearer auth
                                          ▼
                                   Open-Call server (this repo, on a VPS)
                                     │            │
                          AudioBridge│            │ Gemini Live session
                     (24kHz -> 16kHz,│            │ (persistent WebSocket,
                      20ms frames,   │            │  setup-first, resumption,
                      jitter queue)  │            │  compression, VAD, tools)
                                          ▼
                                   Gemini Live (gemini-3.8-live)
                                   16kHz PCM in / 24kHz PCM out

 Tools available to the AI:  lookup_kb  (facts ONLY from kb/)
                             transfer_to_human  (when KB has no answer)
```

Components:

| Path | What it does |
|---|---|
| `src/gemini/liveSession.ts` | One Gemini Live session per call: setup-first, streaming audio, barge-in, GoAway → resume, KB tools, per-turn latency |
| `src/audio/audioBridge.ts` | Streaming 24 kHz → 16 kHz converter + jitter queue, 640-byte frames, `flush()` for barge-in |
| `src/latency/tracker.ts` | Per-turn latency stats (median / p95 / max) vs the 2000 ms budget |
| `src/kb/knowledgeBase.ts` | Business knowledge base; lookup returns `null` when unknown so the AI hands off instead of inventing |
| `src/security/auth.ts` | Bearer auth (timing-safe), HMAC-SHA256 webhook verify, rate limiter |
| `src/config.ts` | Env config that fails closed in live mode |
| `src/index.ts` | HTTP `/health` + authenticated `/device` WebSocket placeholder |

## Quickstart

```bash
npm install
cp .env.example .env   # fill in locally; NEVER commit .env
npm run build
npm test
npm start              # serves /health on PORT (default 8080)
curl localhost:8080/health
```

Live mode (refuses to start without the required secrets):

```bash
REQUIRE_LIVE=1 npm start
```

## Docs

- [`docs/PLAN.md`](docs/PLAN.md) — phased plan with verification gates
- [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) — functional / non-functional requirements
- [`docs/RESEARCH.md`](docs/RESEARCH.md) — verified research and sources

Upstream: [OpenLine](https://github.com/manohar-k-reddy/openline) (MIT) —
this project does not vendor it; the phone runs the upstream app and
this server talks to it.

## Security rules (non-negotiable)

- The Gemini API key lives **only** in the server environment. Never on
  the phone, never in git. Use a paid Gemini tier in production (free-tier
  data may be used by Google — see `docs/RESEARCH.md`).
- Device channel: WSS + Bearer token. Outbound calls: rate limits, daily
  caps, and a destination allowlist (enforcement lands in Phase 2).
- Webhooks: HMAC-SHA256 verified, timing-safe.
