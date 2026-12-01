# Open-Call

An AI voice call agent that speaks to customers on **real mobile SIM calls**
(Nepal NTC / Ncell), built on:

- an Android phone running the upstream **OpenLine** app (default dialer,
  no root) which bridges cellular call audio to a server,
- this Node.js / TypeScript server, and
- **Gemini Live** (`gemini-3.8-live`) doing direct audio-to-audio —
  no separate speech-to-text → LLM → text-to-speech chain.

## Honest status — read this first

- **Code complete; awaiting owner values + Phase 0.** All Muse-side
  code (Phases 1–2) and the Phase 3 production pack are done and
  tested. What remains is the owner's part: real `.env` values
  (`npm run preflight` checks them) and the Phase 0 device test.
- **Phase 0 (device verification) is NOT done yet.** OpenLine upstream
  has only been tested by its author on one device (Vivo V40, Android 16).
  Until two-way SIM audio is proven on *our* exact phone, on both NTC
  and Ncell, this project is not yet a working phone agent.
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

The owner's full architecture diagrams (system + model-router
flowchart) are implemented and mapped box-by-box in
[`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — including the
multi-model router, customer memory, business tools, and the admin
dashboard.

Components:

| Path | What it does |
|---|---|
| `src/gemini/liveSession.ts` | One Gemini Live session per call: setup-first, streaming audio, barge-in, GoAway → resume, KB tools, per-turn latency |
| `src/gemini/adapter.ts` | Event-based adapter between the callback-style session and the orchestrator |
| `src/gemini/routedSession.ts` | Model-routed Gemini side: wraps the adapter + `ModelRouter`; mid-call quota (429) / disconnect switches the call to the next model on the same API key, capped per call, one terminal error when the pool is exhausted |
| `src/call/orchestrator.ts` | One call wired end to end: state machine, audio both ways, barge-in flush, fallback (>2500 ms / Gemini failure), handoff, clean teardown |
| `src/openline/client.ts` | OpenLine REST + media-stream client: bearer auth, one retry on network error only, webhook verify, guarded dialling |
| `src/audio/audioBridge.ts` | Streaming 24 kHz → 16 kHz converter + jitter queue, 640-byte frames, `flush()` for barge-in |
| `src/latency/tracker.ts` | Per-turn latency stats (median / p95 / max) vs the 2000 ms budget, breach checks |
| `src/kb/knowledgeBase.ts` | Business knowledge base; lookup returns `null` when unknown so the AI hands off instead of inventing |
| `src/security/auth.ts` | Bearer auth (timing-safe), HMAC-SHA256 webhook verify, rate limiter |
| `src/security/callGuard.ts` | Outbound-call gate: allowlist + daily cap + per-minute rate |
| `src/sim/` | Fake phone + fake Gemini for the no-key, no-phone simulate harness |
| `src/ai/modelRouter.ts` | Intelligent model router (owner flowchart): 3.8 Live → 3 Flash Live → 2.5 Native Audio → local, health/cooldown/quota, per-call stickiness, explicit failover only; async-only models never carry a live call |
| `src/ai/localAi.ts` | Local pipeline integration point (Kriti ASR → Qwen → Swar TTS): interface + honest `UnavailableLocalAi` until the owner deploys the models |
| `src/memory/customerStore.ts` | Customer memory: profiles, preferences/follow-ups, summaries, call history; `identify()` = caller ID; file-backed JSON with atomic writes |
| `src/tools/businessTools.ts` | AI business tools: `lookup_product` (KB-only facts), `schedule_callback`, `create_lead`, `check_customer` |
| `src/call/registry.ts` | In-memory live-call registry feeding the dashboard |
| `src/admin/dashboard.ts` | Admin dashboard page (vanilla JS, no build step): Live Calls, Call Analytics, Customer Management, AI Models/Quotas/Settings |
| `src/log.ts` | Structured JSON logger; `maskPhone` keeps numbers out of logs |
| `src/config.ts` | Env config that fails closed in live mode; local-AI flags (`LOCAL_AI_ENABLED`, `KRITI_URL`, `QWEN_URL`, `SWAR_URL`) |
| `src/index.ts` | HTTP `/health` (latency stats + uptime), `/admin` dashboard + bearer-authenticated `/api/admin/*`, authenticated `/device` WebSocket |

## Quickstart

```bash
npm install
cp .env.example .env   # fill in locally; NEVER commit .env
npm run build
npm test
npm run simulate       # 20-turn simulated call with fakes — must PASS (no key/phone needed)
npm run preflight      # checks the owner's .env values are in place (names only)
npm start              # serves /health on PORT (default 8080)
curl localhost:8080/health
```

## Deployment

Docker: `Dockerfile` + `docker-compose.yml`. Bare metal:
`deploy/opencall.service` (systemd) + `deploy/Caddyfile.example`
(TLS/WSS reverse proxy). Full runbook (deploy, rollback, kill
switch): [`deploy/README.md`](deploy/README.md). Step-by-step:
[`docs/SETUP.md`](docs/SETUP.md).

Live mode (refuses to start without the required secrets):

```bash
REQUIRE_LIVE=1 npm start
```

## Docs

- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — owner's architecture diagrams (Mermaid + images) with a box-by-box implementation mapping
- [`docs/PLAN.md`](docs/PLAN.md) — phased plan with verification gates + phase status table
- [`docs/SETUP.md`](docs/SETUP.md) — VPS, OpenLine phone, verify, go-live checklist
- [`docs/PHASE0-TEST.md`](docs/PHASE0-TEST.md) — fill-in device test sheet (owner's gate)
- [`docs/SECURITY.md`](docs/SECURITY.md) — security checklist with per-item status
- [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) — functional / non-functional requirements
- [`docs/RESEARCH.md`](docs/RESEARCH.md) — verified research and sources
- [`docs/REVIEWS.md`](docs/REVIEWS.md) — AI review cross-check (accepted / rejected claims)

Upstream: [OpenLine](https://github.com/manohar-k-reddy/openline) (MIT) —
this project does not vendor it; the phone runs the upstream app and
this server talks to it.

## Security rules (non-negotiable)

- The Gemini API key lives **only** in the server environment. Never on
  the phone, never in git. Use a paid Gemini tier in production (free-tier
  data may be used by Google — see `docs/RESEARCH.md`).
- Device channel: WSS + Bearer token. Outbound calls: rate limits, daily
  caps, and a destination allowlist — enforced by `CallGuard` on the
  dial path (`placeGuardedCall`). Full status: `docs/SECURITY.md`.
- Webhooks: HMAC-SHA256 verified, timing-safe.
