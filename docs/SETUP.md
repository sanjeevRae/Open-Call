# Open-Call — Setup

Code is complete. What remains is (1) the owner's values in `.env`,
and (2) the Phase 0 device test (`docs/PHASE0-TEST.md`). Do not skip
either.

## A. VPS

```bash
git clone <this repo> open-call
cd open-call
cp .env.example .env   # fill in the values below — never commit .env
npm run preflight      # must PASS before you deploy (it FAILS until .env exists)
```

### Values the owner must supply (all blank placeholders in `.env.example`)

| Key | What it is | Notes |
|---|---|---|
| `AI_ENGINE` | Voice engine: `nepvoice` (default) or `gemini` | `nepvoice` = the owner's self-hosted NepVoice AI service (primary since 2026-12-04). `gemini` = the dormant Gemini Live path. |
| `NEPVOICE_URL` | Base URL of the NepVoice service | e.g. `http://127.0.0.1:9100` if co-hosted. Required in live mode when `AI_ENGINE=nepvoice`. The contract it must expose: `docs/NEPVOICE-INTEGRATION.md`. |
| `GEMINI_API_KEY` | Gemini API key, **paid tier** | **Only needed when `AI_ENGINE=gemini`.** Server only. Never on the phone, never in git. Free tier lets Google use call content — not acceptable for customer calls. |
| `OPENLINE_API_KEY` | API key of the upstream OpenLine server | Created in the OpenLine server console/settings. |
| `OPENLINE_SERVER_URL` | Where the OpenLine server runs | e.g. `http://127.0.0.1:8081` if co-located. |
| `DEVICE_AUTH_SECRET` | Long random bearer secret for the `/device` channel | Generate: `openssl rand -hex 32` |
| `PORT` | Listen port | Default 8080. |
| `CALL_ALLOWLIST` | Comma-separated numbers that may be called | Anything not listed is refused by CallGuard. Start with only your own test numbers. |
| `CALL_DAILY_CAP` | Max outbound calls per UTC day | Start low (e.g. 20). |
| Domain / tunnel | Public HTTPS/WSS address for the phone to reach the server | Via Caddy (`deploy/Caddyfile.example`) or a tunnel (Tailscale Funnel / Cloudflare Tunnel). Plain HTTP over the public internet is not acceptable. |

### Optional: the agent's voice (Gemini engine only)

*This section applies only when `AI_ENGINE=gemini`. On the
default NepVoice engine, the voice is whichever voice the NepVoice
service itself is configured with — Open-Call has no voice
settings for it.*

Three optional `.env` settings choose how the agent sounds:

- `VOICE_NAME` — a prebuilt Gemini voice (default `Leda`). Any of the
  30 Live API voice names works. **This is the voice the agent
  actually uses on the Gemini Developer API (AI Studio key).**
- `VOICE_SAMPLE_PATH` — a **custom (replicated) voice** recording.
  The file is loaded and validated at startup exactly as described
  below, but read the gate note before expecting to hear it.
- `VOICE_REPLICATION` — the gate for actually sending the sample.
  Default `off`. **On the Gemini Developer API, `gemini-3.8-live`
  accepts `replicated_voice_config` but silently ignores it** —
  voice replication there works only on the TTS models; on Live it
  requires Vertex AI with an allowlisted project (verified; see
  `docs/VOICE-PLAN.md`). So on the AI Studio key, leave this `off`:
  the prebuilt voice is used, the sample is not uploaded, and the
  server logs one startup line saying so. Set it to `on` only on a
  Vertex/allowlisted deployment, where the sample then overrides
  `VOICE_NAME`.

To supply a custom voice (for the future Vertex path — recording
it now means it is ready, and the same speaker can also record the
greeting/farewell clips described in `docs/VOICE-PLAN.md`):

1. **Get the speaker's permission** — a written, revocable release
   covering AI replication of their voice, commercial use on live
   calls, and sending the sample to Google. The recording is a
   person's voice likeness: only use a voice you have the speaker's
   consent to use (your own, a team member's, a hired voice
   artist's).
2. **Record ~15 seconds** (inside the 10-20 s window) of that one
   speaker, in a quiet room, speaking naturally — no "radio voice".
   Google recommends a storyteller-style read (a few sentences with
   some emotion and range) for the best replication quality. For
   Nepali calls, record the sample **in Nepali**.
3. **Save it as WAV, mono, 16-bit PCM** (24 kHz preferred; 16 /
   44.1 / 48 kHz are accepted and resampled at startup). Prefer the
   lossless WAV original over an MP3 export. A headerless raw PCM
   file at 24 kHz also works, but WAV is safer because the format
   is declared in the file.
4. **Set `VOICE_SAMPLE_PATH`** to the file's path on the server and
   restart. The file is loaded and validated at startup — a missing,
   stereo, or wrong-length file aborts the server with a
   plain-language error instead of failing the first call. There is
   no upload or training step: when the gate is on, the sample is
   sent once inside each session's setup message.

### Co-hosting on one VPS (the default deployment)

The OpenLine server, Open-Call, and the NepVoice service all run
on the **same VPS** and talk over localhost:

- OpenLine server — `OPENLINE_SERVER_URL` (e.g. `http://127.0.0.1:8081`)
- NepVoice service — `NEPVOICE_URL` (e.g. `http://127.0.0.1:9100`)
- Open-Call — `PORT` (default 8080)

Size the VPS with headroom: **NepVoice's own budget is ~2 vCPU /
8 GB**, and Open-Call + the OpenLine server need capacity on top
of that, plus room for call peaks. If the box is tight, NepVoice
turns get slower before anything breaks — measure the cascade
latency in Phase 0 on the real box (see
`docs/NEPVOICE-INTEGRATION.md` for per-stage targets), and set the
orchestrator's `fallbackLatencyMs` to ~6000 ms for this engine.

### Connect NepVoice from the admin dashboard

`NEPVOICE_URL` in `.env` is only the starting point. Once the
server is running, an admin can (re)point Open-Call at a NepVoice
service from the dashboard — no `.env` edit, no restart:

1. Open `/admin`, enter the bearer token, and find the
   **NepVoice AI** section.
2. Paste the NepVoice service base URL (e.g.
   `http://127.0.0.1:9100`) and click **Connect**.
3. The server probes `GET {url}/health` first and saves the URL
   **only if** the service answers healthy (`{ ok: true }`). A
   failed probe saves nothing and the dashboard shows why.
4. New calls use the connected URL immediately. **Disconnect**
   removes it and the `.env` value (if any) applies again.

The admin setting persists in `data/engine-settings.json`
(override the location with `SETTINGS_PATH`) and overrides
`NEPVOICE_URL` until disconnected; `.env` remains the fallback.
The section also shows the active engine, the effective URL, where
it came from (Admin setting / .env), and a live status pill from a
fresh health probe.

### Run it — Docker route

```bash
docker compose up -d --build
curl localhost:8080/health
```

### Run it — systemd route (no Docker)

```bash
npm ci && npm run build
sudo cp deploy/opencall.service /etc/systemd/system/
sudo systemctl daemon-reload && sudo systemctl enable --now opencall
curl localhost:8080/health
```

Put Caddy (or your tunnel) in front for TLS/WSS — see
`deploy/Caddyfile.example` and `deploy/README.md` (runbook).

## B. OpenLine server + phone (upstream)

Upstream: https://github.com/manohar-k-reddy/openline (MIT) — follow
its docs for the server install; the phone steps that matter:

1. Dedicated Android phone, **Android 11+**, SIM that can make calls.
   Phone make/model: __________ Android version: ______ Build: __________
2. Install the OpenLine app (APK from upstream releases).
3. Set OpenLine as the **default phone app** (dialer role).
4. Complete the one-time **wireless-debugging pairing** (pairing code
   from the phone's Wireless debugging screen). **No root needed.**
5. Disable battery optimisation for the app.
6. Point the app at your server's public WSS address and pair it
   (QR / device credentials from the OpenLine console).
7. **Reboot note:** after every phone reboot, the phone must be on
   Wi-Fi once so the audio helper restarts; after that, calls work
   on mobile data until the next reboot.

## C. Verify without a phone

```bash
npm test            # full unit + drill suite
npm run simulate    # 20-turn simulated call; must print PASS (p95 <= 2000 ms)
npm run preflight   # owner's-values check; PASS only once .env is real
```

## D. Go-live checklist

- [ ] `.env` filled with real values; `npm run preflight` PASS
- [ ] NepVoice service running on the VPS and answering `GET /health` (when `AI_ENGINE=nepvoice`)
- [ ] Paid Gemini tier confirmed on the key (only when `AI_ENGINE=gemini`)
- [ ] `CALL_ALLOWLIST` contains only intended numbers; cap is set
- [ ] Phase 0 test sheet (`docs/PHASE0-TEST.md`) — every P0 row PASS
- [ ] AI disclosure + consent line reviewed (legal, Nepal) — `docs/PLAN.md` Phase 3
- [ ] `/health` reachable over HTTPS; latency block shows turns/median/p95
- [ ] Kill switch understood: `deploy/README.md` → Incident steps
