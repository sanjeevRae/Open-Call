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

---

# Round 2 reviews (2026-11-30) — completion round

Both reviewers were asked for working code portions plus a
completion check. Both answers were cross-checked line by line
against the code already built and tested in this repo. Neither
reviewer's code was imported wholesale; specific verified ideas
were integrated and are credited below.

## Gemini (Auto, owner's Chrome) — orchestrator + latency harness

Rejected as code: its CallOrchestrator assumes an EventEmitter
audio bridge with `push24kHz()` and `'frame'` events, a tracker
method `recordTurn(callId, latencyMs)`, and an EventEmitter Gemini
session. None of those match this repo's real APIs (bridge is
`push()`/`drain()`, tracker is `recordTurn(speechEndAtMs,
firstAudioAtMs)`, the session is callback-based behind
`src/gemini/adapter.ts`). Importing it would have broken a tested
system. Its answer also contradicted itself twice (watchdog
reference-equality claim vs its own code; its bug list calling
ringing→active invalid while its transition table permits it).

Accepted (one real gap): a **dead-air watchdog**. The built
orchestrator only fell back when a turn's latency was measured —
a Gemini session that hangs and never emits audio would have left
the caller in silence forever. Integrated as
`CallOrchestrator.markSpeechEnd()`: arms a timer at speech END
(Gemini's version armed it at the first audio frame, which
false-fires whenever a caller simply talks longer than the
threshold), disarms on first audio / turnLatency / barge-in, and
falls back on expiry. Two new tests cover both directions
(hung session → fallback; fast answer → no false fallback).

Its state machine, bound-listener teardown and latency harness
duplicated what the built, tested code already does.

## ChatGPT (Thinking, owner's Chrome) — OpenLine client + checklist

Its ~30 KB client.ts was NOT imported: it is 846 lines of
unverifiable-against-live code (its own author notes it was only
mock-tested) that would replace this repo's smaller, tested client
and add nothing the built client lacks on the REST surface.

Confirmed by it (second source, still not live-tested):
- Answer/hangup routes `/v1/calls/{id}/answer` and
  `/v1/calls/{id}/hangup` — matches this client's configurable
  defaults; the client header note was updated accordingly.
- Create returns HTTP 202 with `call.id`; the stream has a start
  JSON message, a `clear` command for queued audio, and a JSON
  stop message — noted for the Phase 0 live verification.
- Two stream modes exist (`stream.url` agent-hosted vs client
  connect) and must not be combined for one call — this client
  already sends `stream.url` when supplied and its connectStream
  default is the alternative mode; they are never both used.

Accepted and fixed (two real gaps):
1. **Duplicate-call ambiguity on retry.** If OpenLine accepted the
   POST but the response was lost, the one network retry can place
   a second call, and upstream documents no idempotency guarantee.
   Fix: every `placeCall` now sends a stable `metadata.requestId`
   (caller-supplied or generated), identical across the retry, so
   duplicates are reconcilable. Test asserts both attempts carry
   the same id.
2. **Daily cap was in-memory only.** A process restart reset
   CallGuard's counts, defeating the cap. Fix: optional
   `persistPath` with atomic save on every `record()` and load on
   construct; `CALL_GUARD_STATE_PATH` documented in `.env.example`.
   Restart round-trip test added. (Its SQLite suggestion was not
   taken — a JSON counts file matches the customer store's existing
   pattern and adds no dependency.)

Already present (it listed them as missing; they were not):
graceful SIGTERM/SIGINT shutdown, `/health`, webhook HMAC
verification (`verifyWebhook`), structured per-call logs, the full
simulated E2E it recommends as "the next milestone" — orchestrator,
fakes, AudioBridge path and latency CLI all predate its answer.

Deferred honestly: durable webhook event-id deduplication across
restarts (in-memory only today) — recorded here as a known Phase 2
item rather than silently claimed.

## Round 3 — Voice plan review (2026-12-01)

Subject: the custom (replicated) voice plan — record a 10-20 s
sample, load it via `VOICE_SAMPLE_PATH`, and send
`replicated_voice_config` in every `gemini-3.8-live` session
setup on the free AI Studio key.

Verdicts:
- **ChatGPT (Thinking): reject as written.** Build the call agent
  around a reliable prebuilt voice first; keep the replicated
  voice behind a feature flag, enabled only after Google confirms
  access on the chosen API surface.
- **Gemini (max): adopt with changes** — the same substance:
  replicated voice does not work on the Developer API Live path;
  use a prebuilt voice + persona prompt now, gate the sample.

Verified against primary sources (the finding both reviewers
converged on, confirmed independently):

- **Replicated voice is NOT supported on `gemini-3.8-live` via
  the Gemini Developer API.** The setup field is accepted without
  error but silently ignored. Google staff answer, official AI
  Developers Forum, 2026-10-27: custom voice replication
  (`replicated_voice_config`, and stored voices from
  `POST /v1beta/voices`) is supported on the TTS models
  (`gemini-3.8-flash-tts`, `gemini-3.8-flash-lite-tts`), not on
  Live through the Developer API. On Vertex AI it exists but is
  restricted to allowlisted projects.
- **Resumption handles must not cross models.** Both reviewers
  flagged it; Google's documentation treats the model as fixed
  for a session and its resumption examples reconnect to the
  same model. Fix applied: `RoutedGeminiSession` now connects a
  failover session fresh, with no handle; handles are used only
  on the same-model GoAway path inside `GeminiLiveSession`.
- **Model-ID correction.** The router's backup IDs
  (`gemini-3-flash-live`, `gemini-2.5-flash-native-audio`) were
  Vertex-style IDs. The Developer API IDs are
  `gemini-3.1-flash-live-preview` and
  `gemini-2.5-flash-native-audio-preview-12-2025`. Router and
  tests updated.

Accepted and implemented (see `docs/VOICE-PLAN.md` for the full
plan): default prebuilt voice changed Kore → Leda; sample sending
gated behind `VOICE_REPLICATION=on` (default off, startup log
line when a sample is loaded but unused); Nepali persona rules
added to the system instruction (Kathmandu Nepali, तपाईं
register, no Hindi substitution, Nepali number/rupee/date
pronunciation, consistent voice); pre-recorded greeting/farewell
clips recorded as a bridge idea for the device-glue phase.

Left UNVERIFIED (recorded, not acted on):
- The alleged `gemini-3.1-flash-live-preview` bug in which
  `speechConfig` is silently ignored on that model — claimed by
  one reviewer, no primary source found. Phase 0 will hear it if
  it is real.
- The report that the preview model IDs were slated for
  retirement in Nov 2026 — unverified. Harmless by design either
  way: a failed backup connect is marked unhealthy and the router
  continues down the chain.

**Lesson:** the original replicated-voice feature was built from
Vertex AI documentation while the runtime calls the Developer
API. Same model name, different surface, different feature set —
and the failure mode is silent acceptance, so nothing would ever
have errored. Rule going forward: for every Gemini feature, check
which API surface the doc page belongs to before building on it,
and treat "accepted without error" as no evidence the feature
ran.
