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
| `GEMINI_API_KEY` | Gemini API key, **paid tier** | Server only. Never on the phone, never in git. Free tier lets Google use call content — not acceptable for customer calls. |
| `OPENLINE_API_KEY` | API key of the upstream OpenLine server | Created in the OpenLine server console/settings. |
| `OPENLINE_SERVER_URL` | Where the OpenLine server runs | e.g. `http://127.0.0.1:8081` if co-located. |
| `DEVICE_AUTH_SECRET` | Long random bearer secret for the `/device` channel | Generate: `openssl rand -hex 32` |
| `PORT` | Listen port | Default 8080. |
| `CALL_ALLOWLIST` | Comma-separated numbers that may be called | Anything not listed is refused by CallGuard. Start with only your own test numbers. |
| `CALL_DAILY_CAP` | Max outbound calls per UTC day | Start low (e.g. 20). |
| Domain / tunnel | Public HTTPS/WSS address for the phone to reach the server | Via Caddy (`deploy/Caddyfile.example`) or a tunnel (Tailscale Funnel / Cloudflare Tunnel). Plain HTTP over the public internet is not acceptable. |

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
- [ ] Paid Gemini tier confirmed on the key
- [ ] `CALL_ALLOWLIST` contains only intended numbers; cap is set
- [ ] Phase 0 test sheet (`docs/PHASE0-TEST.md`) — every P0 row PASS
- [ ] AI disclosure + consent line reviewed (legal, Nepal) — `docs/PLAN.md` Phase 3
- [ ] `/health` reachable over HTTPS; latency block shows turns/median/p95
- [ ] Kill switch understood: `deploy/README.md` → Incident steps
