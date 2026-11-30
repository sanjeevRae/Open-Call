# Open-Call — Production runbook

Pack complete; **live deployment is the owner's step** (needs the
owner's VPS, domain, and keys — see `docs/SETUP.md`).

## Deploy

Docker route:

```bash
git pull
cp .env.example .env   # first time only; fill in real values
npm run preflight      # must PASS (run via npx tsx scripts/preflight.ts if deps aren't installed on the host)
docker compose up -d --build
curl localhost:8080/health
```

systemd route:

```bash
git pull
npm ci && npm run build
sudo systemctl restart opencall
curl localhost:8080/health
```

## Restart

```bash
docker compose restart open-call     # Docker
sudo systemctl restart opencall      # systemd
```

## Rollback

```bash
git log --oneline -5                 # find the last good commit
git revert <bad-commit>              # never force-push a rollback
npm run build && npm test            # verify before redeploy
docker compose up -d --build         # or: sudo systemctl restart opencall
curl localhost:8080/health
```

## Monitoring checks

- `GET /health` — status, uptime, and the latency block
  (`turns`, `medianMs`, `p95Ms`, `maxMs`, `breaches`).
  Alert if p95 > 2000 ms or breaches climb.
- Logs are one JSON object per line (`src/log.ts`): watch for
  `"level":"alert"` (latency breach) and `"event":"fallback"`.
- Phone side: OpenLine app connected, battery optimisation off,
  and after any phone reboot do the Wi-Fi-once step
  (`docs/PHASE0-TEST.md`).

## Incident steps — kill switch

If the agent misbehaves, a key leaks, or calls go somewhere wrong:

1. **Stop the service**: `docker compose stop open-call` or
   `sudo systemctl stop opencall`.
2. **Revoke the device**: unpair/revoke the phone in the OpenLine
   console; rotate `DEVICE_AUTH_SECRET`.
3. **Revoke the API keys**: rotate `GEMINI_API_KEY` (Google AI
   Studio) and `OPENLINE_API_KEY` (OpenLine console).
4. **Check the logs** for the affected callIds (numbers are masked;
   correlate by time + callId).
5. Restart only after the cause is fixed and `npm run preflight`
   passes with the new values.

## Backups

- The KB is a file in git (`kb/`) — the repo is its backup. Keep any
  production KB edits committed.
- Upstream OpenLine keeps its state in a single SQLite file on its
  server — back that file up with the VPS's normal backup job.
- This server is stateless (in-memory latency stats reset on
  restart); nothing else needs backing up.
