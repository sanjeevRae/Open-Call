# Open-Call — Security checklist (with status)

Status key: **CODE** = enforced in this repo · **OWNER** = only the
owner can do it at deploy time · **LATER** = planned, not yet built.

## Secrets & keys

| Item | Status |
|---|---|
| Gemini API key lives only in the server environment; never on the phone, never in git | CODE (`.env` git-ignored, config fails closed, key never logged) |
| Paid Gemini tier for production (free tier permits Google data use) | OWNER |
| API key IP restriction (only the VPS may use it) | OWNER (set in Google AI Studio / Cloud console) |
| Key rotation (90 days, and immediately if a key is ever pasted into chat/logs) | OWNER |
| Daily quota + usage-spike alert on the key | OWNER |
| `DEVICE_AUTH_SECRET` is a long random value | OWNER (`openssl rand -hex 32`) |

## Channels & auth

| Item | Status |
|---|---|
| Phone ↔ server over WSS/TLS only (Caddy or tunnel terminates TLS) | OWNER (deploy) — app itself refuses nothing on plain HTTP, so the proxy/tunnel is mandatory |
| Device channel requires Bearer auth, timing-safe compare, fail closed | CODE (`src/security/auth.ts`, `src/index.ts`) |
| OpenLine REST calls carry Bearer auth | CODE (`src/openline/client.ts`) |
| Webhooks verified HMAC-SHA256, timing-safe | CODE (`verifyWebhookSignature`, `OpenLineClient.verifyWebhook`) |
| No unauthenticated call control anywhere | CODE |

## Outbound-call abuse controls

| Item | Status |
|---|---|
| Destination allowlist (exact + prefix rules), fail closed | CODE (`CallGuard`) |
| Daily cap per UTC day | CODE (`CallGuard`) |
| Per-minute rate limit | CODE (`CallGuard` + `RateLimiter`) |
| Guard wired into the dial path (blocked number never reaches the network) | CODE (`placeGuardedCall`, tested) |
| Allowlist contains only intended numbers in production | OWNER |

## Conversation safety

| Item | Status |
|---|---|
| AI answers only from the KB; not found → hand off, never invent | CODE (`lookup_kb` / `transfer_to_human`) |
| AI disclosure + consent line spoken first | CODE (system instruction) — legal review is OWNER (Phase 3) |
| Phone numbers masked in logs (last 3 digits only) | CODE (`maskPhone` in `src/log.ts`) |
| Structured logs carry no raw audio and no full numbers | CODE |

## Operations

| Item | Status |
|---|---|
| Latency breach alerting (>2000 ms alert, >2500 ms fallback) | CODE (orchestrator + tracker) |
| Kill switch: revoke device + API keys, stop service | Documented in `deploy/README.md` — OWNER executes |
| Dependency + secret scan in CI | LATER (CI runs build/test/simulate today) |
| Recording storage/retention policy (if recording is ever added — upstream has none today) | LATER / OWNER legal review |
