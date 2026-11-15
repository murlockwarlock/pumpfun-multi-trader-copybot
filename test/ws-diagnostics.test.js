import test from "node:test";
import assert from "node:assert/strict";
import { summarizeWebsocketEvents } from "../scripts/ws-diagnostics.mjs";

const row = (at, event, extra = {}) => ({ at: new Date(at).toISOString(), event, ...extra });

test("websocket diagnostics separates cumulative health counters from window events", () => {
  const events = [
    row("2026-11-15T00:00:00Z", "health", { launchFollow: { wsErrors: 3800, dataGapCount: 4, rpc: { errors: 1 } }, targetHealth: [] }),
    row("2026-11-15T00:00:01Z", "websocket_open", { websocketSource: "fallback" }),
    row("2026-11-15T00:00:02Z", "subscribed", { websocketSource: "fallback", sourceName: "candidate_4rt" }),
    row("2026-11-15T00:00:03Z", "subscribed", { websocketSource: "fallback", sourceName: "sniper_7ufmve" }),
    row("2026-11-15T00:00:04Z", "subscribed", { websocketSource: "fallback", sourceName: "kaaox" }),
    row("2026-11-15T00:00:05Z", "websocket_heartbeat", { websocketSource: "fallback", rttMs: 15 }),
    row("2026-11-15T00:00:06Z", "websocket_closed", { websocketSource: "primary", code: 1006, clean: false, reconnectInMs: 120000 }),
    row("2026-11-15T00:00:07Z", "health", { launchFollow: { wsErrors: 3801, dataGapCount: 4, rpc: { errors: 2 } }, targetHealth: [] })
  ];
  const report = summarizeWebsocketEvents(events);
  assert.equal(report.health.wsErrors.first, 3800);
  assert.equal(report.health.wsErrors.last, 3801);
  assert.equal(report.health.wsErrors.delta, 1);
  assert.equal(report.close.primary.codes["1006"], 1);
  assert.equal(report.heartbeat.fallback.rttMs.p50, 15);
  assert.equal(report.diagnosis.fallbackHasThreeSubscriptions, true);
});

test("diagnostics do not call an idle target a proven data loss", () => {
  const report = summarizeWebsocketEvents([row("2026-11-15T00:00:00Z", "health", {
    launchFollow: { wsErrors: 1, dataGapCount: 0, rpc: { errors: 0 } },
    targetHealth: [{ name: "candidate_4rt", wallet: "w", lastWsMessageAt: null, cursor: "c" }]
  })]);
  assert.equal(report.targets[0].observedInWindow, false);
  assert.equal(report.diagnosis.noMessagesCouldBeInactivity, true);
  assert.equal(report.health.dataGapCount.last, 0);
});
