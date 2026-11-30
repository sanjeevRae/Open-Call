# Open-Call — Requirements

## 1. Functional requirements

| # | Requirement |
|---|---|
| F1 | Answer inbound SIM calls (NTC/Ncell) on the OpenLine phone with an AI agent |
| F2 | Place outbound SIM calls from an authenticated, allowlisted request only |
| F3 | Hold a natural two-way voice conversation via Gemini Live native audio (no STT→LLM→TTS chain) |
| F4 | Speak the AI-disclosure + consent line first; continue only after consent |
| F5 | Answer factual questions only via `lookup_kb` against the business KB |
| F6 | `transfer_to_human` when the KB has no answer, the customer asks, or money/commitments are involved |
| F7 | Support barge-in: customer speech during AI speech stops playback immediately |
| F8 | Survive the ~10-minute Gemini connection limit mid-call via GoAway + session resumption |
| F9 | Record per-turn latency and call outcome (with consent status) for review |
| F10 | Respond in the customer's language (Nepali or English) |

## 2. Non-functional requirements

### 2.1 Latency (hard)

First audible response = customer speech-end → first AI audio played.

| Stage | Budget |
|---|---|
| Turn-end detection (VAD silence 350 ms + padding) | 300–400 ms |
| Phone → server → Gemini transport | 100–250 ms |
| Gemini first audio | 500–900 ms |
| 24k→16k conversion + framing | 100–200 ms |
| **Total** | **1.0–1.75 s (target), ≤ 2.0 s (hard cap)** |

Rules: stream in 20–40 ms chunks; persistent Gemini session per call
(no reconnect per turn); pre-warm session + KB at ring time; play the
first audio chunk immediately instead of waiting for a full sentence.
0 ms is impossible — anyone claiming it is wrong. p95 is measured with
`LatencyTracker`, never estimated.

### 2.2 Security checklist

- [ ] Gemini API key in server env only — never on the phone, never in git
- [ ] Paid Gemini tier for production (free-tier data-use terms)
- [ ] Device channel over WSS with Bearer/JWT auth; unauthenticated
      connections rejected (fail closed)
- [ ] No unauthenticated call control anywhere (REST or WS)
- [ ] Outbound: rate limits + daily caps + destination allowlist
- [ ] Webhooks verified with HMAC-SHA256, timing-safe comparison
- [ ] Secrets never logged; `.env` git-ignored; secret scan before push
- [ ] Call recordings/audio stored only per the retention policy (Phase 3)

### 2.3 Correct information

- The AI states facts **only** from `kb/` via `lookup_kb`.
- A KB miss returns `null` → the AI says it does not know and offers /
  performs `transfer_to_human`. Inventing a price, time, discount, or
  availability is a release-blocking bug.
- KB content is owned by the business; placeholder facts in
  `kb/business.example.json` must be replaced and verified before pilot.
- The system instruction (disclosure, KB-only rule, hand-off rule) is
  built in `src/gemini/liveSession.ts` and versioned with the code.

### 2.4 Reliability

- Gemini connection limit ~10 min: handle `GoAway`, reconnect with the
  resumption handle (valid 2 h), keep the conversation context.
- Context-window compression enabled so long calls do not die on a
  full context window.
- Gemini or network failure → spoken fallback + human transfer, never
  silence or a dropped call without explanation.
- Phone-side failure (reboot, app kill) must be detected by heartbeat
  and alert a human; recovery is a Phase 0 verification item.
- Every claim in this document maps to a test or a Phase checklist
  item in `docs/PLAN.md`.
