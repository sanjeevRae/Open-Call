# Open-Call — Plan

Reviewer credits: research synthesis + Gemini Auto review +
ChatGPT Thinking review, all 2026-11-30. Cross-check of both AI
reviews against primary sources: `docs/REVIEWS.md` (several claims
from both reviewers were stale or wrong and were rejected there).

Rule for every phase: a phase is done only when its verification boxes
are checked with evidence (logs, recordings, measured numbers) — not
when the code merely exists.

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

- [ ] Wire `/device` WebSocket in `src/index.ts` to `GeminiLiveSession`
      (device PCM in → Gemini; Gemini audio → `AudioBridge` → device)
- [ ] Pre-warm: open the Gemini session and load the KB when the call
      starts ringing, not after the customer speaks
- [ ] Latency harness: synthetic + real calls logged per turn via
      `LatencyTracker`; report median / p95 / max
- [ ] **Verify:** p95 first-audio ≤ 2000 ms over ≥ 30 real turns
- [ ] Barge-in test: customer interrupts mid-sentence; AI audio stops
      immediately (`interrupted` → `AudioBridge.flush()`)
- [ ] KB test: ask 10 questions in the KB (correct answers) and 10
      outside it (must say "don't know" / offer a human, zero invented facts)
- [ ] Disclosure line is spoken first and the call waits for consent

## Phase 2 — Hardening & failover

- [ ] GoAway / reconnection drill: force session drops; resumption
      handle restores context (handles valid 2 h); compression on
- [ ] Gemini outage behaviour: model/API down → polite fallback message
      + transfer to human, never dead air or a crashed call
- [ ] Network degradation tests (phone on weak Wi-Fi / 4G failover)
- [ ] Outbound-call controls enforced: rate limits, daily cap,
      destination allowlist, business-hours window
- [ ] Webhook endpoints (if added) HMAC-SHA256 verified; all secrets
      env-only; dependency + secret scan in CI
- [ ] Call logging with consent status, latency stats dashboard,
      alerting when p95 breaches budget
- [ ] Multi-model fallback design reviewed (switch only on failure,
      never mid-conversation without cause)

## Phase 3 — Production & legal (Nepal)

- [ ] Legal review: AI disclosure + consent opening line (required
      before production), call-recording consent, data retention policy
- [ ] Paid Gemini tier in production (free tier permits Google data use)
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
