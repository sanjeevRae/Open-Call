# Open-Call — Architecture (owner diagrams, implemented)

This document takes the owner's two architecture diagrams and maps
**every box** to what actually exists in this repo, honestly:

- **IMPLEMENTED** — code exists, with tests.
- **INTEGRATION POINT** — interface + config exist and fail honestly
  until the owner wires real infrastructure.
- **OWNER-LATER** — not built; needs the owner's infrastructure,
  accounts, or a product decision. Nothing here pretends otherwise.

Owner's original images:

- System architecture: ![System architecture](assets/architecture-system.png)
- Model-router fallback flowchart: ![Model router flowchart](assets/architecture-router.png)

## Two honest equivalences (read before the diagrams)

1. **"FastAPI Backend" in the diagram = this Node/TypeScript
   service.** Upstream OpenLine is Node/TypeScript and this server
   is Node/TypeScript. There is no FastAPI (or any Python) anywhere
   in the system, and none will be introduced — the diagram's
   "FastAPI Backend" box is the backend-API role, fulfilled by
   `src/index.ts` + the modules below.
2. **"React Dashboard" in the diagram = the server-served admin
   dashboard.** `GET /admin` serves one vanilla-JS page (no build
   step) with the same four sections, backed by the authenticated
   `/api/admin/*` JSON APIs. A React rewrite is a front-end swap
   against those same APIs — OWNER-LATER, not a missing backend.

## Diagram 1 — System architecture (Mermaid recreation)

```mermaid
flowchart TB
    Customer["Customer / Lead"]
    Network["NTC / Ncell Mobile Network"]
    Customer <-->|"Incoming / Outgoing calls"| Network
    Network <-->|"Cellular voice"| Phone["Android Phone + SIM"]
    Phone <--> OpenLineApp["OpenLine Android App<br/>Call control + two-way audio"]
    Leads["Approved Outbound Leads"] --> OpenLineApp

    subgraph VPS["YOUR EXISTING VPS"]
        Gateway["Secure WebSocket Gateway"]
        Backend["Backend API<br/>(diagram: 'FastAPI Backend' =<br/>this Node/TypeScript service)"]
        subgraph Dashboard["ADMIN DASHBOARD"]
            DashUI["Admin Dashboard UI<br/>(diagram: React; here: server-served page)"]
            DashModels["AI Models / Quotas / Settings"]
            DashAnalytics["Call Analytics / Reports"]
            DashCustomers["Customer Management"]
            DashLive["Live Calls"]
        end
        Orchestrator["Call Session Orchestrator"]
        Router["Intelligent AI Model Router"]
        Health["Model Health / Quota Monitor"]
        Health --> Router
        subgraph Pool["MULTI-MODEL AI POOL"]
            G38["Gemini 3.8 Live<br/>Primary"]
            G3F["Gemini 3 Flash Live<br/>Backup 1"]
            G25["Gemini 2.5 Flash Native Audio<br/>Backup 2"]
            GThink["Gemini 3.8 Extended Thinking<br/>Optional reasoning (async)"]
            GTrans["Gemini Transcribe / Translate<br/>Specialized processing (async)"]
        end
        subgraph LocalAI["LOCAL OPEN-SOURCE AI"]
            Kriti["Kriti Telephony<br/>Nepali ASR"]
            Qwen["Qwen<br/>Local language model"]
            Swar["Swar<br/>Nepali TTS"]
            Kriti --> Qwen --> Swar
        end
        CallerID["Caller Identification"]
        subgraph Memory["CUSTOMER MEMORY AND DATA"]
            Profiles["Customer Profiles"]
            Prefs["Preferences / Interests / Follow-ups"]
            Summaries["Conversation Summaries"]
            History["Call History"]
        end
        subgraph Tools["Business Tools"]
            Callback["Callback / Appointment Scheduler"]
            CRM["CRM / Leads / Orders"]
            Product["Product / Price / Stock"]
        end
        Backend --- DashUI
        DashUI --- DashModels & DashAnalytics & DashCustomers & DashLive
        Orchestrator --> Router
        Router --> G38 & G3F & G25 & GThink & GTrans
        Router --> LocalAI
        Orchestrator --> CallerID
        CallerID --> Memory
        Orchestrator --> Tools
        Gateway -->|"Live audio + call events"| Orchestrator
    end

    Owner["Business Owner / Operator"] --> Backend
    Owner --> DashUI
    OpenLineApp <-->|"Secure WebSocket<br/>16 kHz PCM audio"| Gateway
```

## Diagram 2 — Model-router fallback flowchart (Mermaid recreation)

```mermaid
flowchart TB
    Start{"Gemini 3.8 Live available?"}
    Start -->|Yes| Session["Start conversational session"]
    Start -->|No| B1{"Gemini 3 Flash Live available?"}
    B1 -->|Yes| Session
    B1 -->|No| B2{"Gemini 2.5 Native Audio available?"}
    B2 -->|Yes| Session
    B2 -->|No| Local{"Local AI available?"}
    Local -->|Yes| Session
    Local -->|No| Fallback["Safe fallback / human assistance"]
    Session --> Monitor["Monitor 429, 5xx, timeout and disconnect"]
    Monitor -->|Session healthy| Session
    Monitor -->|Session lost| HealthCheck["Check model health and quota"]
    HealthCheck --> Start
    NewSession["New AI call session"] --> HealthCheck
```

Implemented by `src/ai/modelRouter.ts`: `selectModel()` walks the
same order; `reportFailure(kind)` covers the monitored 429 / 5xx /
timeout / disconnect cases; per-call stickiness means the flowchart
is walked **once per call** (and again only on an explicit
`failoverCall()`), never between sentences.

## Mapping table — every diagram box

| Diagram box | Status | Where / notes |
|---|---|---|
| Customer / Lead | IMPLEMENTED (counterparty) | Real callers on real SIM calls; leads enter via `create_lead` (`src/tools/businessTools.ts`) |
| NTC / Ncell Mobile Network | OWNER-LATER | The carriers themselves; Phase 0 tests both (`docs/PHASE0-TEST.md`) |
| Android Phone + SIM | OWNER-LATER | Owner's handset; Phase 0 gate |
| OpenLine Android App | INTEGRATION POINT | Upstream app (not vendored); this server talks to it via `src/openline/client.ts` + `/device` WSS |
| Approved Outbound Leads | IMPLEMENTED | `CallGuard` allowlist + daily cap (`src/security/callGuard.ts`), enforced on the dial path (`placeGuardedCall`) |
| Secure WebSocket Gateway | IMPLEMENTED | `/device` WSS with mandatory Bearer auth when configured; TLS terminated at Caddy (`deploy/Caddyfile.example`) |
| Backend API ("FastAPI Backend") | IMPLEMENTED | This Node/TypeScript service (`src/index.ts`) — see equivalence note 1; no Python anywhere |
| Admin Dashboard UI ("React Dashboard") | IMPLEMENTED (prototype) | Server-served vanilla-JS page at `GET /admin` (`src/admin/dashboard.ts`) — see equivalence note 2 |
| AI Models / Quotas / Settings (dashboard) | IMPLEMENTED | `GET /api/admin/models` — router health, quota used/caps, candidate order, async pool |
| Call Analytics / Reports | IMPLEMENTED | `GET /api/admin/analytics` — turns / median / p95 / max / breaches from `LatencyTracker` |
| Customer Management (dashboard) | IMPLEMENTED | `GET /api/admin/customers` — profiles from `CustomerStore` |
| Live Calls (dashboard) | IMPLEMENTED | `GET /api/admin/live-calls` — `ActiveCallRegistry` (`src/call/registry.ts`) the orchestrator registers into |
| Call Session Orchestrator | IMPLEMENTED | `src/call/orchestrator.ts` — state machine, audio wiring, barge-in, fallback, handoff, dead-air watchdog |
| Intelligent AI Model Router | IMPLEMENTED | `src/ai/modelRouter.ts` — Diagram 2, incl. stickiness + explicit failover only |
| Model Health / Quota Monitor | IMPLEMENTED | Router health state + quota counters (`reportSuccess`/`reportFailure`, cooldowns, caps), surfaced via `/api/admin/models` |
| Gemini 3.8 Live — Primary | IMPLEMENTED | `src/gemini/liveSession.ts` (current default Live model, v1beta) |
| Gemini 3 Flash Live — Backup 1 | INTEGRATION POINT | Router candidate #2; selectable today via router config/failover — a live session on it needs the owner's Gemini account/quota |
| Gemini 2.5 Flash Native Audio — Backup 2 | INTEGRATION POINT | Router candidate #3. **Deprecated-risk**: legacy preview line, kept last-resort per the diagram (see `docs/REVIEWS.md`) |
| Gemini 3.8 Extended Thinking — optional reasoning | INTEGRATION POINT | Async-only in the router (`ASYNC_MODELS`, `isAsyncRole`) — never selectable for a live call |
| Gemini Transcribe / Translate — specialized | INTEGRATION POINT | Async-only in the router (`ASYNC_MODELS`) — post-call transcription/translation slot |
| Kriti Telephony Nepali ASR | INTEGRATION POINT | `LocalAiPipeline.transcribe()` in `src/ai/localAi.ts`; `KRITI_URL` config; model itself is OWNER infra |
| Qwen Local language model | INTEGRATION POINT | `LocalAiPipeline.respond()`; `QWEN_URL` config |
| Swar Nepali TTS | INTEGRATION POINT | `LocalAiPipeline.synthesize()`; `SWAR_URL` config |
| Local AI as a live fallback path | INTEGRATION POINT | Router candidate `local`, gated on `LOCAL_AI_ENABLED` (default off); `UnavailableLocalAi` fails honestly until deployed |
| Caller Identification | IMPLEMENTED | `CustomerStore.identify(phone)` (`src/memory/customerStore.ts`) |
| Customer Profiles | IMPLEMENTED | `CustomerStore` profiles (file-backed JSON, atomic writes) |
| Preferences / Interests / Follow-ups | IMPLEMENTED | `CustomerStore` preferences + followUps; callbacks land here via `schedule_callback` |
| Conversation Summaries | IMPLEMENTED | `CustomerStore.addSummary()` (summaries may be produced async post-call) |
| Call History | IMPLEMENTED | `CustomerStore.addCallRecord()` / `callHistory` |
| Callback / Appointment Scheduler | IMPLEMENTED | `schedule_callback` tool (`src/tools/businessTools.ts`) — stored as a profile follow-up |
| CRM / Leads / Orders | IMPLEMENTED (lead intake) / OWNER-LATER (full CRM) | `create_lead` tool records leads on the profile; a real external CRM/orders system is an owner integration |
| Product / Price / Stock | IMPLEMENTED | `lookup_product` tool — facts ONLY from the KB; price/stock `null` when the KB doesn't state them, never invented |
| Business Owner / Operator | IMPLEMENTED (role) | Operator uses `/admin` + `/api/admin/*` with the bearer token |

## What is deliberately NOT claimed

- No live call has run yet: Phase 0 (owner's phone, both carriers)
  is still the gate — see `docs/PLAN.md`.
- The local AI models (Kriti/Qwen/Swar) are not deployed; the
  pipeline is an interface that reports itself unavailable.
- Backup Gemini models are router candidates, not yet exercised on
  real calls; the primary (`gemini-3.8-live`) is the only wired
  live session today.
