# Primary/fallback WebSocket diagnostic — 15 Nov 2026

Evidence files:

- [server-ws-probe-2026-11-15.json](evidence/server-ws-probe-2026-11-15.json)
- [server-finalized-crosscheck-2026-11-15.json](evidence/server-finalized-crosscheck-2026-11-15.json)
- [server-ws-diagnostic-2026-11-15.json](evidence/server-ws-diagnostic-2026-11-15.json)

## Technical verdict

The primary and fallback URLs resolve to the same provider host but are authenticated independently. One bounded probe per endpoint produced:

| Check | Primary | Fallback |
|---|---|---|
| DNS | IPv4/IPv6 records present | IPv4/IPv6 records present |
| TCP IPv4 | 2/2 successful | 2/2 successful |
| TCP IPv6 | 0/2 (`NETWORK_FAILURE`) | 0/2 (`NETWORK_FAILURE`) |
| TLS | TLS 1.3 | TLS 1.3 |
| HTTP Upgrade | 429 | 101 WebSocket accepted |

This rules out DNS, IPv4 TCP and TLS as the primary-specific cause. It also rules out a client-side inability to perform the WebSocket upgrade: the same server and client-side probe receives `101` from fallback. The primary endpoint returns `429` before a WebSocket is opened, matching the service telemetry (`1006`, `connectionAgeMs=0`, no pong/subscribe timeout). The most likely class is provider-side per-endpoint/API-key rate limiting or endpoint policy; an exact quota bucket is not observable from the client and remains **UNKNOWN**. IPv6 is a shared network limitation, not primary-specific.

The launch-follow `4/4` RPC errors are separate from the bot-wide counters: the health sample reports method `getAccountInfo`, `rateLimited=4`, `budgetRejected=0`. A bounded finalized probe subsequently received `HTTP_429` from both configured HTTP endpoints (execution and fallback), so this is provider throttling, not the local 120/min budget gate. The worker's quote budget is currently 8 requests/s and 120/min; the diagnostic budget is isolated at 2/s and 4/min. Do not raise these limits until a provider quota/key is confirmed. The minimum safe configuration is a non-rate-limited read-only HTTP endpoint for finalized verification, with the existing local gates retained; otherwise finality remains UNKNOWN.

The production service was not changed or restarted. The reconnect/backoff/diagnostic changes in the PR are code-only until an explicitly approved deployment.

## Fallback completeness

Fallback had three ACKs and healthy heartbeat RTT in the journal. In the revised analyzer, the latest 24-hour window contains 83,771,430 ms of proven full three-target coverage, 3,235 ms of proven downtime, and 2,617,297 ms of UNKNOWN state at the window boundary before named ACKs were observed. A health field saying `subscriptions=3` alone is `UNKNOWN`, not full coverage. The current historical journal has no per-signature delivery provenance for many `confirmed_transaction` rows, so fallback health is not presented as proof that every finalized trade was received.

## Finalized cross-check

The read-only cross-check found 137 sniper and 6 Kaaox observed source signatures in the selected day. It classified 38 sniper and all 6 Kaaox rows as having a WS-time field; 99 sniper rows remain WS/backfill ambiguous because the old journal did not persist a delivery source. Both configured HTTP RPC endpoints returned `HTTP_429` for every `getTransaction` batch. Therefore finalized status, missing signatures, and “backfill-only” status are **UNKNOWN** for this run; no absence of loss is claimed and no historical quote is substituted. candidate_4rt had zero observed signatures, so it is `UNPROVEN_NO_OBSERVATIONS`, not a proven subscription loss.

Future collection must persist `deliverySource` (`websocket`, `websocket_fallback`, `backfill`) before processing and must retain a finalized signature catalog separately from quote records. A non-rate-limited read-only RPC or provider quota increase is required before claiming per-signature completeness.
