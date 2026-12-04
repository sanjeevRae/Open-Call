# Open-Call ↔ NepVoice AI — Integration Contract

**Decision (owner, 2026-12-04):** NepVoice AI — the owner's
self-hosted cascade from the separate NepVoice project — is
Open-Call's **primary voice engine**. It runs on the same VPS as
Open-Call and the OpenLine server. Gemini Live stays in the repo,
dormant, selectable with `AI_ENGINE=gemini`.

This document is the service contract the **NepVoice project must
expose** for Open-Call to use it. Open-Call's client is
`src/ai/nepvoiceClient.ts` (`HttpNepVoicePipeline`); the session
that drives it turn-by-turn is `src/call/cascadeSession.ts`
(`CascadeSession`).

## Division of responsibility

**Open-Call owns:** call control (OpenLine, the phone, the call
state machine), the business knowledge base and its grounding rule,
business tools, customer memory, call guards, logging, and the
admin surface.

**NepVoice is only:** the ears (speech → text), the phrasing brain
(text → reply text), and the mouth (text → speech). It holds **no**
business facts of its own and makes **no** call decisions.

## Endpoints (one base URL, `NEPVOICE_URL`)

> **How the connection is established:** an admin enters this base
> URL in the Open-Call admin dashboard (or it comes from
> `NEPVOICE_URL`); before saving it, Open-Call probes
> `GET /health` and expects `{ ok: true }` — an unhealthy URL is
> never saved. See `docs/SETUP.md`, "Connect NepVoice from the
> admin dashboard".

### `GET /health`

Response `200` with JSON body:

```json
{ "ok": true }
```

Anything else (non-2xx, timeout, `ok` not `true`) counts as
unavailable. Open-Call caches the result for 15 s.

### `POST /transcribe` — ears

- Request body: **raw audio bytes**, `Content-Type:
  application/octet-stream`.
- Audio format: **16 kHz, mono, signed 16-bit little-endian PCM**
  (`s16le`) — exactly what the phone leg delivers; one full caller
  utterance per request (Open-Call sends on speech end, not as a
  stream).
- Response `200`, JSON: `{ "text": "<transcript>" }`.
- An unintelligible utterance should return `{ "text": "" }`, not
  an error — Open-Call treats an empty transcript as "nothing was
  said" and simply waits for the next utterance.

### `POST /respond` — phrasing brain

- Request body, JSON:

```json
{
  "text": "<caller transcript>",
  "context": {
    "callId": "<call id>",
    "kbContext": "<the KB answer text Open-Call looked up>"
  }
}
```

- Response `200`, JSON: `{ "text": "<reply>" }`.
- **Grounding rule (hard):** the reply may ONLY use facts from
  `context.kbContext`. Open-Call looks the caller's question up in
  the business KB *before* calling `/respond`, and on a KB miss it
  never calls `/respond` at all (it hands the call to a human).
  So `/respond`'s job is to *phrase* the supplied fact naturally —
  never to add prices, times, availability, or any fact of its own.
- **Length rule:** replies are spoken on a phone call — keep them
  to **1–2 short sentences**. Open-Call synthesizes sentence by
  sentence, so punctuation (`.` `!` `?` `।`) directly controls
  how quickly the first audio reaches the caller.
- Match the caller's language (Nepali or English), as the
  transcript and `kbContext` indicate.

### `POST /synthesize` — mouth

- Request body, JSON: `{ "text": "<one sentence>" }`.
- Response `200`: **raw audio bytes** — **24 kHz, mono, signed
  16-bit little-endian PCM** (`s16le`), no container/header. This
  is the rate Open-Call's audio bridge expects from any AI side.
- Open-Call calls this once per sentence, in order, and plays the
  results back-to-back. The first sentence's audio is what the
  caller's latency is measured on — return it as fast as possible.

## Operational expectations

- **One call at a time is acceptable.** There is one SIM and one
  phone; requests for a call arrive strictly sequentially (a turn's
  transcribe → respond → synthesize calls never overlap the next
  turn's). No concurrency handling is required for v1.
- **Errors:** any stage may return a non-2xx status on failure.
  Open-Call converts it to a typed error and falls the call back
  (polite fallback / human handoff) — a NepVoice failure must
  never hang a request. Open-Call's per-request timeout is
  **15 s**; a stage that cannot answer in time should fail fast
  instead.
- **Target latencies per stage** (same-VPS, localhost — measure,
  don't assume; Phase 0 verifies end to end):
  - `/transcribe`: ≤ 1.5 s for a typical utterance (≤ 10 s of audio)
  - `/respond`: ≤ 1.5 s
  - `/synthesize`: ≤ 1.5 s to first sentence's audio complete
  - Whole turn (speech end → first audio): ~4.5 s worst case is
    the planning number; Open-Call deployments on this engine
    should set the orchestrator `fallbackLatencyMs` to ~6000 ms
    (see `docs/PLAN.md`, 2026-12-04 decision) so healthy cascade
    turns are not mistaken for dead air.
- **Privacy:** call audio and transcripts stay on the owner's VPS.
  That is the point of this engine — no call content leaves for a
  third-party API. NepVoice must not forward audio or text to any
  external inference service.
- **Disclosure:** Open-Call speaks the KB disclosure line through
  `/synthesize` at the start of the first answered turn. NepVoice
  needs no special handling for it — it is just the first sentence
  it is asked to speak.
