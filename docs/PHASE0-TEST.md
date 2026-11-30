# Phase 0 — Device Test Sheet (fill in by hand)

**Sign-off rule: Phase 1 live calls are allowed ONLY when every P0
row below passes, on this exact phone, on both carriers.** Any P0
failure = stop, change phone/Android version, retest from scratch.

## Test phone

| Field | Value |
|---|---|
| Make / model | |
| Android version | |
| Build number | |
| OpenLine app version / commit | |
| SIM 1 carrier + number (masked) | |
| SIM 2 carrier + number (masked) | |
| Tester / date | |

## NTC

| # | Test | Result (PASS/FAIL) | Notes |
|---|---|---|---|
| P0-1 | Inbound call: caller audio reaches the server intelligibly | | |
| P0-2 | Inbound call: server audio is heard by the caller (injected into the call) | | |
| P0-3 | Outbound call: two-way audio | | |
| P0-4 | Echo: caller does NOT hear themselves; AI does not hear itself / loop | | |
| P0-5 | Silent handset: nothing plays from the phone speaker/earpiece during the call | | |
| P0-6 | Reboot recovery: reboot, Wi-Fi once, then a call works with no manual re-pairing | | |
| P0-7 | Mobile data: call audio works off Wi-Fi (after the post-reboot Wi-Fi step) | | |
| P0-8 | Phone locked during a call: audio unaffected | | |
| P0-9 | Long call ≥ 12 minutes: stable, no dropouts | | |

## Ncell

| # | Test | Result (PASS/FAIL) | Notes |
|---|---|---|---|
| P0-1 | Inbound call: caller audio reaches the server intelligibly | | |
| P0-2 | Inbound call: server audio is heard by the caller (injected into the call) | | |
| P0-3 | Outbound call: two-way audio | | |
| P0-4 | Echo: caller does NOT hear themselves; AI does not hear itself / loop | | |
| P0-5 | Silent handset: nothing plays from the phone speaker/earpiece during the call | | |
| P0-6 | Reboot recovery: reboot, Wi-Fi once, then a call works with no manual re-pairing | | |
| P0-7 | Mobile data: call audio works off Wi-Fi (after the post-reboot Wi-Fi step) | | |
| P0-8 | Phone locked during a call: audio unaffected | | |
| P0-9 | Long call ≥ 12 minutes: stable, no dropouts | | |

## Latency log (real calls, from the server's LatencyTracker / /health)

| Date | Carrier | Turns measured | Median (ms) | p95 (ms) | Max (ms) | Within 2000 ms budget? |
|---|---|---|---|---|---|---|
| | | | | | | |
| | | | | | | |

Target: p95 first-audio ≤ 2000 ms over ≥ 30 real turns. Quote
measured numbers only — never estimates.

## Sign-off

- [ ] Every P0 row PASS on NTC **and** Ncell
- [ ] Latency log filled with measured numbers
- Signed: ______________________  Date: ____________
