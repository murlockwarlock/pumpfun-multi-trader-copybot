import fs from "node:fs";

function timeOf(row) {
  const value = row.at ?? row.time ?? row.atMs;
  if (Number.isFinite(value)) return Number(value);
  const parsed = Date.parse(value ?? "");
  return Number.isFinite(parsed) ? parsed : null;
}

function percentile(values, p) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (!sorted.length) return null;
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil(sorted.length * p / 100) - 1))];
}

function quantiles(values) {
  const numbers = values.filter(Number.isFinite);
  return { n: numbers.length, p50: percentile(numbers, 50), p95: percentile(numbers, 95), p99: percentile(numbers, 99) };
}

function increment(map, key) {
  const normalized = key == null || key === "" ? "unknown" : String(key);
  map[normalized] = (map[normalized] ?? 0) + 1;
}

function perChannel(events, predicate) {
  const out = {};
  for (const row of events.filter(predicate)) {
    const channel = row.websocketSource ?? row.channel ?? "unknown";
    (out[channel] ??= []).push(row);
  }
  return out;
}

function coverage(events, from, to) {
  const channels = new Map();
  const ensure = name => channels.get(name) ?? (channels.set(name, { connected: false, targets: new Set(), coveredMs: 0, partialMs: 0, unavailableMs: 0, targetMs: {} }), channels.get(name));
  let cursor = from;
  const accrue = at => {
    const end = Math.max(cursor, Math.min(to, at));
    const duration = end - cursor;
    if (duration <= 0) return;
    for (const state of channels.values()) {
      if (state.connected && state.targets.size) state.coveredMs += duration;
      else if (state.connected) state.partialMs += duration;
      else state.unavailableMs += duration;
      for (const target of state.targets) state.targetMs[target] = (state.targetMs[target] ?? 0) + duration;
    }
    cursor = end;
  };
  for (const row of events.filter(r => {
    const t = timeOf(r);
    return t != null && t >= from && t <= to && ["websocket_open", "subscribed", "websocket_closed", "websocket_error", "websocket_handshake_timeout"].includes(r.event);
  }).sort((a, b) => timeOf(a) - timeOf(b))) {
    accrue(timeOf(row));
    const state = ensure(row.websocketSource ?? row.channel);
    if (row.event === "websocket_open") state.connected = true;
    if (row.event === "subscribed") {
      state.connected = true;
      if (row.sourceName) state.targets.add(row.sourceName);
    }
    if (["websocket_closed", "websocket_error", "websocket_handshake_timeout"].includes(row.event)) {
      state.connected = false;
      state.targets.clear();
    }
  }
  accrue(to);
  return Object.fromEntries([...channels].map(([name, state]) => [name, {
    coveredMs: state.coveredMs,
    partialMs: state.partialMs,
    unavailableMs: state.unavailableMs,
    targetMs: state.targetMs,
    targetCountAtEnd: state.targets.size
  }]));
}

export function summarizeWebsocketEvents(input, { from = null, to = null } = {}) {
  const rows = (Array.isArray(input) ? input : String(input).split(/\r?\n/).map(line => {
    try { return JSON.parse(line); } catch { return null; }
  }).filter(Boolean)).map(row => ({ ...row, _time: timeOf(row) })).filter(row => row._time != null).sort((a, b) => a._time - b._time);
  const first = rows[0]?._time ?? Date.now();
  const last = rows.at(-1)?._time ?? first;
  const start = from == null ? first : (Number.isFinite(from) ? from : Date.parse(from));
  const end = to == null ? last : (Number.isFinite(to) ? to : Date.parse(to));
  const events = rows.filter(row => row._time >= start && row._time <= end);
  const byEvent = {};
  for (const row of events) increment(byEvent, row.event ?? "untyped");
  const closes = perChannel(events, row => row.event === "websocket_closed");
  const closeSummary = Object.fromEntries(Object.entries(closes).map(([channel, values]) => [channel, {
    count: values.length,
    codes: values.reduce((out, row) => (increment(out, row.code), out), {}),
    clean: values.filter(row => row.clean === true).length,
    reasons: values.reduce((out, row) => (increment(out, row.reason || ""), out), {}),
    reconnectDelayMs: quantiles(values.map(row => Number(row.reconnectInMs))),
    connectionAgeMs: quantiles(values.map(row => Number(row.connectionAgeMs))),
    lastPongAgeMs: quantiles(values.map(row => Number(row.lastPongAgeMs))),
    firstAt: values[0]?._time ?? null,
    lastAt: values.at(-1)?._time ?? null
  }]));
  const heartbeat = perChannel(events, row => row.event === "websocket_heartbeat");
  const heartbeatSummary = Object.fromEntries(Object.entries(heartbeat).map(([channel, values]) => [channel, {
    count: values.length,
    rttMs: quantiles(values.map(row => Number(row.rttMs))),
    firstAt: values[0]?._time ?? null,
    lastAt: values.at(-1)?._time ?? null
  }]));
  const health = events.filter(row => row.event === "health" && row.launchFollow);
  const firstHealth = health[0] ?? null;
  const lastHealth = health.at(-1) ?? null;
  const readHealth = (row, field) => field === "rpc.errors" ? row.launchFollow?.rpc?.errors : row.launchFollow?.[field];
  const healthCounter = field => {
    const values = health.map(row => Number(readHealth(row, field))).filter(Number.isFinite);
    const resets = values.slice(1).filter((value, index) => value < values[index]).length;
    return { first: values[0] ?? null, last: values.at(-1) ?? null, delta: values.length ? values.at(-1) - values[0] : null, resets };
  };
  const targetHealth = lastHealth?.targetHealth ?? [];
  const targetMessages = targetHealth.map(target => ({
    name: target.name,
    wallet: target.wallet,
    lastWsMessageAt: target.lastWsMessageAt ?? null,
    cursor: target.cursor ?? null,
    observedInWindow: target.lastWsMessageAt ? Date.parse(target.lastWsMessageAt) >= start : false
  }));
  const subscriptions = events.filter(row => row.event === "subscribed").reduce((out, row) => {
    const channel = row.websocketSource ?? "unknown";
    const target = row.sourceName ?? row.sourceWallet ?? "unknown";
    (out[channel] ??= {})[target] = (out[channel][target] ?? 0) + 1;
    return out;
  }, {});
  const targetEvents = events.filter(row => row.event === "target_trade").reduce((out, row) => {
    const key = row.sourceName ?? row.sourceWallet ?? "unknown";
    (out[key] ??= { total: 0, BUY: 0, SELL: 0, signatures: new Set() }).total++;
    if (row.side === "BUY" || row.side === "SELL") out[key][row.side]++;
    if (row.sourceSignature ?? row.signature) out[key].signatures.add(row.sourceSignature ?? row.signature);
    return out;
  }, {});
  const backfill = events.filter(row => row.event === "backfill_ok").map(row => ({
    at: row.at ?? null, sourceName: row.sourceName ?? null, wallet: row.sourceWallet ?? row.wallet ?? null,
    signaturesFound: row.signaturesFound ?? null, signaturesProcessed: row.signaturesProcessed ?? null,
    signaturesQuarantined: row.signaturesQuarantined ?? null, cursor: row.cursor ?? null
  }));
  return {
    window: { from: new Date(start).toISOString(), to: new Date(end).toISOString(), durationMs: Math.max(0, end - start), parsedRows: rows.length, rows: events.length },
    events: byEvent,
    close: closeSummary,
    heartbeat: heartbeatSummary,
    subscriptions,
    targetEvents: Object.fromEntries(Object.entries(targetEvents).map(([key, value]) => [key, { ...value, signatures: value.signatures.size }])),
    backfill,
    coverage: coverage(rows, start, end),
    health: { samples: health.length, firstAt: firstHealth?._time ?? null, lastAt: lastHealth?._time ?? null,
      wsErrors: healthCounter("wsErrors"), dataGapCount: healthCounter("dataGapCount"),
      rpcErrors: healthCounter("rpc.errors"), latest: lastHealth ? { launchFollow: lastHealth.launchFollow, websocketChannels: lastHealth.websocketChannels } : null },
    targets: targetMessages,
    diagnosis: {
      wsErrorsAreCumulative: health.length > 1 && healthCounter("wsErrors").delta !== null,
      primaryClose1006: (closeSummary.primary?.codes?.["1006"] ?? 0) > 0,
      heartbeatTimeouts: byEvent.websocket_heartbeat_timeout ?? 0,
      subscribeTimeouts: byEvent.websocket_subscribe_timeout ?? 0,
      subscriptionErrors: byEvent.subscription_error ?? 0,
      fallbackHasThreeSubscriptions: Object.values(subscriptions.fallback ?? {}).reduce((n, count) => n + count, 0) >= 3,
      noMessagesCouldBeInactivity: targetMessages.every(target => !target.observedInWindow)
    }
  };
}

if (process.argv[1] && process.argv[1].endsWith("ws-diagnostics.mjs")) {
  const arg = name => { const index = process.argv.indexOf(name); return index < 0 ? null : process.argv[index + 1]; };
  const input = arg("--input");
  if (!input) throw new Error("Usage: ws-diagnostics.mjs --input JOURNAL.jsonl [--from ISO] [--to ISO]");
  const result = summarizeWebsocketEvents(fs.readFileSync(input, "utf8"), { from: arg("--from"), to: arg("--to") });
  const output = arg("--output");
  if (output) fs.writeFileSync(output, JSON.stringify(result, null, 2) + "\n");
  console.log(JSON.stringify(result, null, 2));
}
