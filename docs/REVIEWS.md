# Open-Call — AI review cross-check (2026-11-30)

Both external reviews were checked one by one against primary
sources (upstream OpenLine repo/docs, ai.google.dev). Reviewer
scores and claims were never taken at face value.

## Gemini Auto review (user's Chrome, free account max = Auto)

Accepted:
- Audio formats (16 kHz in / 24 kHz out), 20 ms / 640-byte frames
- VAD tuning: END_SENSITIVITY_HIGH, silenceDurationMs 350, prefix 100 ms
- Mumbai / Singapore VPS placement for lower RTT from Kathmandu
- Pre-open the Gemini session on RINGING, not after answer
- Per-turn latency timestamps T0-T3, p95 ≤ 2 s over 50 turns
- Barge-in flush < 250 ms; 30-prompt adversarial KB red-team test
- 24 kHz -> 16 kHz resampler + jitter buffer design (adapted)

Rejected / corrected:
- "Android 10+, root / unlocked bootloader may be required" —
  WRONG. Upstream: Android 11+, no root; default-dialer role +
  one-time wireless-debugging pairing.
- Model `gemini-live-2.5-flash-native-audio` — STALE. Current
  default Live model is `gemini-3.8-live` (Google models page).
- Its resampler code read past the chunk boundary in the FIR
  filter at chunk edges — fixed by design in
  `src/audio/audioBridge.ts` (bounds-clamped sample access) and
  covered by tests.

## ChatGPT Thinking review (user's Chrome, Thinking mode)

Accepted:
- Phase 0 as a hard gate; verdict "proceed, with Phase 0 first"
- Deterministic knowledge-verification layer, not prompt-only
  (already implemented as `lookup_kb` + `transfer_to_human`)
- AEC / AGC are NOT documented in OpenLine — do not assume them;
  echo test stays a P0 gate item
- API key hygiene extras for Phase 2: 90-day rotation, IP
  restriction, daily quota + usage-spike alerts
- Recording governance for Phase 2/3: encrypt at rest, 30-day
  retention, restricted access
- VPS hardening notes: fail2ban, key-only SSH, patch cadence

Rejected / corrected:
- Model `gemini-live-2.5-flash` + v1alpha endpoint, "do not use
  v1beta" — STALE / WRONG per current Google docs. This project
  uses `gemini-3.8-live` over v1beta BidiGenerateContent.
- "OpenLine server uses FastAPI/Uvicorn" — WRONG. Upstream server
  is TypeScript / Node (`server/src/app.ts`).
- "Rooted handset" — WRONG, see above.
- "10 concurrent calls" on one handset — IMPOSSIBLE. One SIM =
  one call at a time; concurrency is a multi-device Phase 2 topic.
- "No transcript is provided by Live" — WRONG. Gemini Live
  provides input/output audio transcription.
- PostgreSQL + Redis in the prototype — DEFERRED. Upstream uses
  one Node process + SQLite; prototype keeps state in-process.
  Postgres/Redis are Phase 2 options, not Phase 1 requirements.
- Its 47 KB session module was NOT imported: it is built on the
  stale model/endpoint above. `src/gemini/liveSession.ts` is an
  original implementation against current docs, with an
  injectable WebSocket factory and fake-socket smoke tests.

## Bottom line

Both reviewers agreed with the research on the architecture and
the Phase 0 gate, and both were wrong on the current Gemini model.
Primary sources win. That is why the model/endpoint facts in this
repo come from ai.google.dev, not from either review.
