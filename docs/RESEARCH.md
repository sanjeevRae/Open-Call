# Open-Call — Verified research (condensed, 2026-11-30)

Only claims checked against primary sources are stated as facts.
Corrections to earlier (stale) assumptions are called out explicitly.

## 1. Upstream OpenLine

- Repo: https://github.com/manohar-k-reddy/openline — **MIT** licensed.
- What it is: an Android **default-dialer** app plus a server component
  that bridges real SIM (cellular) call audio to/from a backend over a
  WebSocket, including a built-in Gemini assistant path.
- **No root required.** Setup needs the app set as default dialer and a
  one-time **wireless-debugging pairing**.
- Platform: Android 11+.
- **Maturity warning:** the upstream repo is very young — 3 commits at
  the time of research, and two-way audio is author-tested on a single
  device (**Vivo V40, Android 16**) only. Compatibility with any other
  phone is *unproven* — hence Phase 0 in `docs/PLAN.md` is a hard gate.
- Ordinary Android apps cannot normally capture/inject cellular call
  audio; OpenLine's dialer-role approach is the special case, and it is
  device/Android-version dependent.

## 2. Gemini Live

- **Current model: `gemini-3.8-live`.**
  ⚠️ Correction: earlier research drafts referenced
  "gemini-2.5-flash native audio" — that is **stale** and must not be
  used in code or docs.
- Transport: WebSocket `BidiGenerateContent` (v1beta); the **setup
  message must be sent first**, before any audio.
- Audio in: **16 kHz, 16-bit LE, mono PCM**. Audio out: **24 kHz PCM**
  (hence the 24k→16k converter in `src/audio/audioBridge.ts`).
- Sessions: a single connection lasts ~10 minutes; the server sends
  **GoAway** before terminating. **Session resumption** handles remain
  valid for **2 hours**. Enable **context-window compression** so long
  sessions do not fail on a full context.
- VAD / turn detection (`automaticActivityDetection`): start and end
  sensitivity **HIGH**, `prefixPaddingMs` 100, `silenceDurationMs` 350
  — tuned for the ≤ 2 s budget (see `docs/REQUIREMENTS.md`).
- Barge-in: server sends `serverContent.interrupted = true`; the
  client must stop playback immediately.
- Auth for production backends: keep the long-lived API key on the
  server; Google also offers **ephemeral tokens** for direct-client
  patterns — not needed here because the phone never talks to Gemini.
- Pricing / data use: the **free tier permits Google to use submitted
  data**; production must use a **paid tier**.

Sources:
- Live API overview: https://ai.google.dev/gemini-api/docs/live-api
- Capabilities: https://ai.google.dev/gemini-api/docs/live-api/capabilities
- Session management (GoAway, resumption, compression):
  https://ai.google.dev/gemini-api/docs/live-api/session-management
- Ephemeral tokens: https://ai.google.dev/gemini-api/docs/ephemeral-tokens
- Pricing: https://ai.google.dev/gemini-api/docs/pricing

## 3. Latency

- 0 ms end-to-end is physically impossible (capture, transport,
  inference, playback all take time). The honest target is
  **≤ 2 s to first audible response, budgeted at 1.0–1.75 s**.
- The single biggest win is architectural: one direct audio-to-audio
  model (Gemini Live) instead of a chained STT → LLM → TTS pipeline,
  plus streaming (small chunks, persistent connection, play first
  chunk immediately) and pre-warming the session before the customer
  speaks. Full budget table: `docs/REQUIREMENTS.md` §2.1.
- All latency figures for this project must come from measurement
  (`src/latency/tracker.ts`), not from vendor claims.

## 4. Security & legal notes

- Gemini key: server-only (env). Phone ↔ server: WSS + bearer/JWT.
  Outbound calling needs rate limits, daily caps, and a destination
  allowlist to prevent abuse/toll fraud. Webhooks: HMAC-SHA256.
- Nepal / production: an **AI disclosure + consent opening line is
  required before production use**; call-recording consent and data
  retention need a legal review (Phase 3). This is a planning note,
  not legal advice.

## 5. What is NOT verified

- Two-way audio on any phone we own (Phase 0).
- Real end-to-end latency on NTC/Ncell + a Nepal-reachable VPS
  (Phase 1 harness).
- Gemini Live Nepali speech quality at call scale (Phase 1 pilot).
