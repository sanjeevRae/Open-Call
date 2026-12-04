# Open-Call — Voice plan (final, Round 3)

How the agent sounds, decided after the Round 3 AI review
(ChatGPT Thinking + Gemini max) and verified against primary
sources. The short version: **on the free AI Studio key the agent
uses a prebuilt voice (Leda) with a Nepali persona prompt. The
custom replicated voice is built and kept, but gated off — it
cannot work on the Gemini Developer API today.**

> **Addendum (2026-12-04): superseded as the primary plan.** The
> owner decided the primary voice engine is now **NepVoice AI**
> (his self-hosted cascade on the same VPS; see `docs/PLAN.md`,
> 2026-12-04 decision, and `docs/NEPVOICE-INTEGRATION.md`). The
> agent's voice on that path is the NepVoice service's own voice.
> Everything below remains the reference for the **optional Gemini
> engine** (`AI_ENGINE=gemini`): the Leda default, the Nepali
> persona material, the failover rules, and the gated replicated
> voice all still apply when that engine is selected.

## (a) Verdict: replicated voice on Live via an AI Studio key is NOT supported

The original custom-voice feature was built from Google's Vertex
AI documentation, where `replicated_voice_config` is documented
for Gemini Live. The runtime, however, calls the **Gemini
Developer API** (AI Studio key) — a different surface with
different rules.

Verified finding: on the Developer API, `gemini-3.8-live`
**accepts `replicated_voice_config` in the setup message but
silently ignores it** — the session speaks in a prebuilt voice
regardless of the sample sent. Source: Google staff answer on the
official AI Developers Forum, 2026-10-27, stating custom voice
replication is supported on the TTS models, not on Live via the
Developer API. Both Round 3 reviewers independently reached the
same conclusion (ChatGPT: "reject as written"; Gemini: "adopt
with changes" — same substance). See `docs/REVIEWS.md` Round 3.

| Surface | Replicated voice on Live? |
|---|---|
| Gemini Developer API (AI Studio key) — what we run | **No** — accepted, silently ignored |
| Gemini TTS models (`gemini-3.8-flash-tts`, `-lite-tts`) | Yes — but TTS is not the Live conversation path |
| Vertex AI, allowlisted projects only | Yes |

## (b) The adopted plan on the free key

- **Model:** `gemini-3.8-live` (primary; see failover below).
- **Voice:** prebuilt **Leda** by default; `VOICE_NAME` overrides
  it with any of the 30 Live API voice names.
- **Persona:** the system instruction carries explicit Nepali
  rules (`buildSystemInstruction` in `src/gemini/liveSession.ts`):
  natural Kathmandu Nepali, respectful तपाईं register, no Hindi
  words or Hindi-style pronunciation substituted for Nepali,
  numbers / prices in rupees (रुपैयाँ) / dates pronounced in
  natural Nepali, consistent voice and pronunciation throughout
  the call.
- **Context compression** is already enabled in session setup, so
  long calls do not die when the context fills.
- **Bridge idea (optional):** pre-recorded greeting and farewell
  clips in the speaker's *real* voice, played locally at call
  start/end, with the Live model handling the conversation in
  between. This gives callers the owner's chosen voice for the
  fixed lines without any replication feature. Playback lands
  with the Phase 1 device glue; it is not wired yet.

## (c) The voice sample's status

Nothing was thrown away:

- The loader (`src/gemini/voiceSample.ts`) and `VOICE_SAMPLE_PATH`
  stay. The file is still loaded and validated at startup, so a
  bad file fails fast exactly as before.
- **Sending** the sample in session setup is gated behind
  `VOICE_REPLICATION=on` (default off). With the gate off, the
  setup payload contains the prebuilt voice only — no ~1 MB of
  sample is uploaded per session to be ignored, and the server
  logs one clear line at startup saying the sample is loaded but
  the prebuilt voice will be used.
- The gate exists for a future Vertex AI / allowlisted move: flip
  one env value and the same sample flows into setup, no rework.

Sample prep (unchanged guidance, see
`docs/VOICE-RECORDING-SCRIPT.md`): target **~15 seconds** (inside
the documented 10-20 s window), one speaker, quiet room, natural
read. Prefer a **lossless WAV original** over MP3 — the loader
accepts both, but MP3's discarded detail cannot be recovered by
conversion.

## (d) Token cost

- A replicated voice costs **no per-reply extra** versus a
  prebuilt voice: replies are billed as the audio the model
  generates, whichever voice renders them.
- The sample itself is a **one-time per-session setup payload**
  (~1 MB base64 for ~15 s of 24 kHz PCM — a few hundred audio
  tokens at most), not a per-turn charge.
- On the **free key there is no bill at all**: usage touches
  quota only. (The gate still defaults off — quota spent sending
  a sample the API ignores is quota wasted.)

## (e) Failover rules

- **Same-model reconnect** (the ~10-minute GoAway path inside
  `GeminiLiveSession`): reuse the session-resumption handle.
- **Cross-model switch** (quota / disconnect, handled by
  `RoutedGeminiSession`): connect the new model **fresh, with NO
  resumption handle** — handles are bound to the model that issued
  them. Server-side state (customer profile, knowledge base)
  persists across the switch; the conversation's audio context
  does not.
- **Chain:** `gemini-3.8-live` → `gemini-3.1-flash-live-preview`
  → `gemini-2.5-flash-native-audio-preview-12-2025` → local →
  safe fallback. These are the Developer API IDs; Vertex uses
  different ones.
- **Nepali caveat:** Nepali is officially listed only for
  `gemini-3.8-live`. Backup-model Nepali quality is unproven —
  it is a Phase 0 test item (below), not an assumption.

## (f) Consent

- **Speaker:** a written, revocable release from the person whose
  voice is recorded, covering AI replication of their voice,
  commercial use on live customer calls, and sending the sample
  to Google. No release, no sample — this applies to the gated
  Vertex path and to any greeting/farewell clips alike.
- **Caller:** the AI disclosure stays the opening line of every
  call (already in the system instruction: the agent identifies
  itself as an AI assistant and asks consent before continuing).
- **Free tier = testing only.** Google may use free-tier content
  to improve its products. A **paid key is required before real
  customer calls** — this was already the rule in
  `docs/SETUP.md` and remains so.

## (g) Self-hosted alternative (the local phase)

There is **no open-source voice-to-voice model that supports
Nepali** today. The realistic self-hosted route is the open
cascade already scaffolded in `src/ai/localAi.ts`, which fills
the router's "local" slot:

**Kriti Telephony** (MIT-licensed Nepali ASR built specifically
for phone calls; small and CPU-friendly) → **local LLM** (Qwen
via Ollama) → **Swar TTS** (Nepali + English; clones a voice
from a 20-30 s sample — the same recording prepared for
`VOICE_SAMPLE_PATH` can serve as its reference).

Honest expectation: on a CPU-only VPS, replies will be slower
(~2.5-6 s) than Gemini Live's ~2 s target. The cascade is the
offline / cost / sovereignty fallback, not the latency leader.

## (h) Still to verify in Phase 0

- Actual availability of the two backup preview models on the
  owner's key, and their Nepali quality versus 3.8 Live.
- Voice drift (if any) of the prebuilt voice on long calls.
- Forced-reconnection behaviour: GoAway resume on the same model,
  and a mid-call cross-model switch, on a real call.
- If the Vertex path is ever pursued: that the replicated voice
  actually renders (listen, don't trust the setup being accepted)
  and whether it survives session resumption there.
