# Open-Call — Plan

Reviewer credits: research synthesis + Gemini Auto review +
ChatGPT Thinking review, all 2026-11-30. Cross-check of both AI
reviews against primary sources: `docs/REVIEWS.md` (several claims
from both reviewers were stale or wrong and were rejected there).

Rule for every phase: a phase is done only when its verification boxes
are checked with evidence (logs, recordings, measured numbers) — not
when the code merely exists.

## Phase status (2026-11-30)

| Phase | Status |
|---|---|
| Phase 0 — device verification | **OWNER** — needs the real phone; cannot be done by Muse |
| Phase 1 — single-call prototype + latency harness | **CODE COMPLETE** — orchestrator, OpenLine client, simulate harness; live-call verification waits on Phase 0 |
| Phase 2 — hardening & failover | **CODE COMPLETE** — CallGuard on the dial path, structured logging, latency alerting, failure drills as tests |
| Phase 3 — production & legal | **PACK COMPLETE** — Docker/systemd/Caddy pack, runbook, preflight; live go-live = **OWNER** values + Phase 0 pass + legal review |

**Owner diagram scope (2026-11-30):** the full architecture from the
owner's two diagrams is now code-complete — model router, customer
memory, business tools, admin dashboard (server-served prototype),
caller identification — and mapped box-by-box in
`docs/ARCHITECTURE.md`. Remaining OWNER/LATER by design: the local AI
models themselves (Kriti/Qwen/Swar deployment), a React rewrite of
the dashboard, and a real external CRM/orders system.

---

## Engine decision (2026-12-04) — NepVoice AI is the primary engine

The owner decided: **the primary voice engine is NepVoice AI** —
his self-hosted cascade from the separate NepVoice project — hosted
on the same VPS as Open-Call and the OpenLine server. The phone
route is the budget Android phone running OpenLine (the phone
decision was made the same day).

What changed in code:

- `AI_ENGINE` config (default `nepvoice`): `nepvoice` builds each
  call's AI side as a `CascadeSession` over `HttpNepVoicePipeline`
  (`src/ai/nepvoiceClient.ts`, `src/call/cascadeSession.ts`);
  `gemini` builds the model-routed Gemini session exactly as
  before. **Gemini code stays in the repo, dormant — it is not
  deleted.**
- The NepVoice service contract is `docs/NEPVOICE-INTEGRATION.md`
  (health / transcribe / respond / synthesize). Open-Call keeps
  owning call control, the KB and its grounding rule, tools, and
  customer memory; NepVoice is ears / phrasing / mouth only.
- KB grounding is enforced on this path too: `CascadeSession`
  looks the transcript up in the KB before `/respond`; a miss
  transfers the call (`kb-miss`) and `/respond` is never called.

Consequences:

- **No API key, no quota, no third-party privacy issue** on the
  primary path: call audio never leaves the owner's VPS.
  `GEMINI_API_KEY` is required only when `AI_ENGINE=gemini`; the
  Phase 3 "paid Gemini tier" item applies only to that engine.
- **Latency now depends on the cascade** (ASR → LLM → TTS in
  series), not on Gemini's audio-to-audio path. Planning numbers
  and per-stage targets are in `docs/NEPVOICE-INTEGRATION.md`;
  they must be **measured in Phase 0**, not assumed. For NepVoice
  deployments, raise the orchestrator's `fallbackLatencyMs` to
  **~6000 ms** (from the 2500 ms Gemini default) so a healthy
  cascade turn is not mistaken for dead air; the 2000 ms figure
  remains a Gemini-path budget, not a NepVoice promise.
- **Phase 0 now tests the whole chain end to end:** phone +
  OpenLine two-way audio AND the NepVoice cascade behind it
  (transcribe/respond/synthesize on the real VPS, real KB
  questions, disclosure spoken first).

---

## Phase 0 — Device verification (THE GATE)

Nothing else matters if the phone cannot do two-way SIM audio.
Upstream OpenLine is young (see `docs/RESEARCH.md`): one tested device,
no root needed, but the app must be the **default dialer** and needs a
one-time **wireless-debugging pairing**.

- [ ] Record the exact test phone: make, model, Android version, build
- [ ] Install upstream OpenLine; set it as default dialer; complete pairing
- [ ] **P0:** Inbound NTC call — caller hears AI-side audio injected into
      the call, and call audio reaches the server intelligibly
- [ ] **P0:** Same test on Ncell
- [ ] **P0:** Outbound call with two-way audio on both carriers
- [ ] **P0:** Echo test — customer does not hear their own voice back,
      AI does not hear itself and loop
- [ ] **P0:** Reboot recovery — phone reboots, OpenLine reconnects and
      takes a call without manual pairing again
- [ ] Long-call test: ≥ 12 minutes (crosses the ~10 min Gemini
      connection limit on the server side later; here: call stability)
- [ ] Battery / heat / charger behaviour over a full day on standby

**Gate:** any P0 failure stops the project here. Fix the device problem
(different phone / Android version) before building further.

## Phase 1 — Single-call prototype + latency harness

Goal: one real call, end to end, with measured latency.
**Code complete** (orchestrator + OpenLine client + adapter + fakes);
the items marked LIVE below can only be verified after Phase 0.

**Model routing is now wired into live session creation**
(`src/gemini/routedSession.ts`): a call's Gemini side is a
`RoutedGeminiSession` in front of the `ModelRouter`, so a quota /
rate-limit failure (429) or an unexpected disconnect mid-call
switches the call to the next model — 3.8 Live → 3 Flash Live →
2.5 Native Audio → safe fallback — on the same API key (a free AI
Studio key is enough to test this). Switches are capped per call
and exhaustion surfaces one terminal error to the orchestrator.
Unit-tested with fake adapters; **live verification still waits on
Phase 0 + a real key**, like every other LIVE item below.

**Replicated (custom) voice option exists** (`VOICE_SAMPLE_PATH`,
`src/gemini/voiceSample.ts`): a 10-20 s owner-supplied recording is
validated at startup and sent in the session setup as
`replicatedVoiceConfig`, so every routed model speaks in that voice
instead of a prebuilt one. Live verification still waits on Phase 0.

- [x] Call wiring code: `CallOrchestrator` connects a phone side to a
      Gemini side (device PCM in → Gemini; Gemini audio → `AudioBridge`
      → device), with `GeminiSessionAdapter` over `GeminiLiveSession`
- [ ] LIVE: wire the real `/device` WebSocket + OpenLine stream into
      the orchestrator on the VPS (needs Phase 0 + owner values)
- [ ] Pre-warm: open the Gemini session and load the KB when the call
      starts ringing, not after the customer speaks
- [x] Latency harness: `npm run simulate` (20 synthetic turns, median /
      p95 / max via `LatencyTracker`, PASS at p95 ≤ 2000 ms)
- [ ] **Verify (LIVE):** p95 first-audio ≤ 2000 ms over ≥ 30 real turns
- [x] Barge-in code + test: customer interrupts mid-sentence; AI audio
      stops immediately (`interrupted` → `AudioBridge.flush()`)
- [ ] KB test (LIVE): ask 10 questions in the KB (correct answers) and 10
      outside it (must say "don't know" / offer a human, zero invented facts)
      — lookup/handoff logic itself is unit-tested
- [ ] Disclosure line is spoken first and the call waits for consent (LIVE)

## Phase 2 — Hardening & failover

**Code complete** — see `docs/SECURITY.md` for the per-item status.

- [x] GoAway / resumption in code: session resumption + compression
      on in `GeminiLiveSession`; disconnect drill as a test
      (Gemini drop mid-call → orchestrator fallback, no crash)
- [x] Gemini outage behaviour in code: error/disconnect → `fallback`
      state + event, AI audio stops; polite fallback prompt + human
      handoff on a real call is a LIVE item after Phase 0
- [ ] Network degradation tests (phone on weak Wi-Fi / 4G failover) — LIVE
- [x] Outbound-call controls enforced: rate limits, daily cap,
      destination allowlist (`CallGuard`, wired via `placeGuardedCall`;
      blocked numbers never reach the network — tested).
      Business-hours window: not built (add when a real schedule exists)
- [x] Webhook verification HMAC-SHA256 (`OpenLineClient.verifyWebhook`);
      all secrets env-only. Dependency + secret scan in CI: LATER
- [x] Structured JSON call logging (numbers masked), `/health` latency
      stats, alert log at >2000 ms, fallback at >2500 ms
- [x] Multi-model fallback implemented (`src/ai/modelRouter.ts`,
      owner's flowchart — see `docs/ARCHITECTURE.md`): health +
      cooldown + quota, per-call stickiness, switch only on explicit
      failover after a failure, never mid-conversation without cause

## Phase 3 — Production & legal (Nepal)

**Pack complete** (Dockerfile, compose, systemd unit, Caddy example,
runbook in `deploy/README.md`, `scripts/preflight.ts`). Live go-live
is the owner's: values + Phase 0 + legal.

- [ ] Legal review: AI disclosure + consent opening line (required
      before production), call-recording consent, data retention policy
- [ ] Paid Gemini tier in production (free tier permits Google data use) — OWNER (preflight + SETUP checklist)
- [ ] Choose VPS region against measured latency (phone in Nepal ↔
      Gemini endpoint); record the decision and the measured numbers
- [ ] Load test: concurrent calls, per-call cost accounting
- [ ] Runbook: phone offline, SIM credit exhausted, VPS down,
      Gemini quota exhausted — each with a named human response
- [ ] Pilot with one business (own KB), human listening to first 50
      calls, error log reviewed daily

---

## Standing checks (every change)

- [ ] `npm run build` green
- [ ] `npm test` green
- [ ] No secret in git (`git grep` for keys before every push)
- [ ] Latency numbers quoted from the tracker, never estimated
