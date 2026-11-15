# Final closure: observer run `15915ccb`

The 48-hour experiment is closed. It is not an active run and it was not restarted.

## Immutable window

- Run: `15915ccb-07c5-4e38-813f-56dceb361511`
- Source: `work/next-copy/combined.jsonl`
- SHA-256: `fa6ecccf762b184da6a432d81e6e548ba2916805b37f84a5332c6325ef629f55`
- 18,606 lines, 9,576,173 bytes
- `2026-11-11T06:53:21.276Z` → `2026-11-11T18:24:39.505Z`
- Observed duration: **11 h 31 m 18.229 s**, not 48 hours
- No `STOP` record. The existing audit records Windows power-off events; process exit code remains UNKNOWN.
- 160 WS gaps (`1006`) and 158 WS errors. The journal is preserved unchanged.

No current or late quote was inserted for a missing historical observation. Finalized/backfill evidence is used for coverage only; it never supplies a quote price.

## Strict confirmed subset

The numbers below use the immutable `run:wallet:signature` key, finalized source evidence, and an eligible BUY before any SELL quote. SELL quotes are modelled closes, not executed transactions.

| Wallet | Signals | Eligible BUY | Timely BUY quote | 10s pairs / net SOL | 30s pairs / net SOL | 120s pairs / net SOL | Target SELL pairs / net SOL | Classification |
|---|---:|---:|---:|---:|---:|---:|---:|---|
| `sssssv2…` | 3,882 | 2,206 | 423 | 312 / -0.166259567 | 279 / -0.141714313 | 324 / -0.162533088 | 172 / -0.066486556 | **INVALID coverage / UNPROVEN profitability** |
| `DGma4…` | 104 | 47 | 17 | 15 / -0.007503393 | 15 / -0.007778010 | 17 / -0.008915459 | 0 / UNKNOWN | **INVALID coverage / UNPROVEN profitability** |
| `Kaaox` (`3j5c4a…`) | 0 | 0 | 0 | 0 / UNKNOWN | 0 / UNKNOWN | 0 / UNKNOWN | 0 / UNKNOWN | **UNPROVEN_NO_OBSERVATIONS** |

All modelled numbers exclude the many UNKNOWN signals caused by gaps, verification, budget, repeat-position and deadline limits. `netWithoutRentRecoveryLamports` is retained in the machine-readable audit; it is not an alternative realized PnL. A negative incomplete subset is not a NO-GO finding for the entire wallet, and a positive subset would not be a GO.

## Current server evidence (read-only, 15 Nov 2026)

Evidence: [server-ws-diagnostic-2026-11-15.json](evidence/server-ws-diagnostic-2026-11-15.json). The current service was not restarted.

The endpoint-level probe and finalized-check limitation are documented in [ws-primary-fallback-diagnostic-2026-11-15.md](ws-primary-fallback-diagnostic-2026-11-15.md).

- systemd: `active`; `STOP_LIVE`: present; `LIVE_TRADER_WALLETS`: `none`; live submitted/unknown/buy/sell/close: all `0`.
- In the last 24h, primary had **2,880** unclean `1006` closes; health `wsErrors` moved from **1,061 to 3,939** (+2,878), proving the counter is cumulative, not a 24-hour gauge. The old “3,823” number was therefore a lifetime/service counter at that earlier read, not a one-day total.
- Primary had `connectionAgeMs=0`, no close reason, no heartbeat timeout, no subscription timeout and no subscription error. This proves an abort before an open/pong/ACK, but not whether the provider or an upstream network path caused it; the exact provider-side root cause is **UNKNOWN** without provider logs.
- Fallback had 3 subscription ACKs, 1,918 heartbeat pongs (RTT p50 15 ms, p95 17 ms), and 81,639,028 ms of the 86,375,723 ms window with all three subscriptions. It is a functioning fallback, not proof that primary had full coverage.
- Backfill/health reported `IDLE_VERIFIED_BY_BACKFILL` and `dataGapCount=0` at the latest heartbeat. Target activity was `kaaox` 9 trades (7 BUY, 2 SELL) and `sniper_7ufmve` 137 trades (17 BUY, 120 SELL); candidate_4rt had no current WS message. This distinguishes inactivity/idle backfill from a proven lost signal. No finalized mismatch is proven by the returned health summary; an independent per-signature finalized export is still required before claiming complete coverage.
- RPC: 4 requests, 4 errors/429, 0 budget rejections in the current launch-follow health counters. Fast verification: 45/45, 0 mismatches/errors. Shadow probes: Kaaox 3/4 completed, sniper 2/17 completed; these are current service counters, not the six historical sniper closes.

## Infrastructure changes in this iteration

- Added `deploy/diagnose-ws.ps1` and `scripts/ws-diagnostics.mjs` for bounded, read-only, timestamped WS diagnostics. It separates window events from cumulative health counters, records per-channel coverage, close codes/reasons, heartbeat RTT, subscription ACKs, reconnect delays, target activity and backfill summaries.
- Primary reconnect backoff no longer resets on a bare `open`; it resets only after all subscriptions remain up for 60 seconds. Immediate pre-open failures are capped at a 120-second retry interval, and handshake/error/stable events are logged. Fallback behavior and execution lanes are unchanged.
- Added run-aware shadow monitoring (`filterNewShadowTrades` and `scripts/shadow-monitor-summary.mjs`). Historical six-trade snapshots without a run ID are excluded from “new” counts; every new row must carry timestamp, run ID, source name and source signature. Missing run ID is `UNKNOWN`, not a repeated current result.

## Next run readiness (not started)

Do not install the supervisor or start another 48-hour run yet. Minimum prerequisites are: provider-side cause/endpoint decision for primary WS, approved server-side supervisor independent of Windows, finalized per-subscription backfill export, and one same-slot confirmed pool snapshot that can fan out local integer quotes for control/$5/$10/$20/$30. STOP_LIVE and `LIVE_TRADER_WALLETS=none` remain mandatory. No real transaction was signed or sent.
