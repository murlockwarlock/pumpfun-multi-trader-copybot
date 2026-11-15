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

function coverage(events, from, to, expectedTargets = 3) {
  const channels = new Map();
  const ensure = name => channels.get(name) ?? (channels.set(name, {
    connected: null,
    targetsKnown: false,
    targets: new Set(),
    fullMs: 0,
    partialMs: 0,
    downtimeMs: 0,
    unknownMs: 0,
    targetMs: {}
  }), channels.get(name));
  const applyHealth = row => {
    for (const channel of row.websocketChannels ?? []) {
      const state = ensure(channel.name);
      // Health has a connection bit and a count, but not subscription IDs. It
      // can prove downtime, never full target coverage by itself.
      if (state.connected === null) state.connected = channel.connected === true;
      if (state.connected === true && Number.isFinite(channel.subscriptions) &&
          state.targetsKnown && state.targets.size !== channel.subscriptions) {
        state.targetsKnown = false;
        state.targets.clear();
      }
    }
  };
  const apply = row => {
    if (row.event === "health") return applyHealth(row);
    if (!["websocket_open", "subscribed", "websocket_closed", "websocket_error", "websocket_handshake_timeout"].includes(row.event)) return;
    const state = ensure(row.websocketSource ?? row.channel);
    if (row.event === "websocket_open") {
      state.connected = true;
      state.targetsKnown = false;
      state.targets.clear();
    } else if (row.event === "subscribed") {
      state.connected = true;
      state.targetsKnown = true;
      if (row.sourceName) state.targets.add(row.sourceName);
    } else if (["websocket_closed", "websocket_error", "websocket_handshake_timeout"].includes(row.event)) {
      state.connected = false;
      state.targetsKnown = true;
      state.targets.clear();
    }
  };
  const classify = state => {
    if (state.connected === null || (state.connected === true && !state.targetsKnown)) return "unknownMs";
    if (state.connected === false) return "downtimeMs";
    if (state.targets.size >= expectedTargets) return "fullMs";
    return "partialMs";
  };
  const ordered = events.filter(row => {
    const t = timeOf(row);
    return t != null && t <= to;
  }).sort((a, b) => timeOf(a) - timeOf(b));
  // Reconstruct the state immediately before the requested window. Without a
  // pre-window ACK/open/close (or an explicit health state), the interval is
  // UNKNOWN rather than incorrectly counted as downtime.
  for (const row of ordered) if (timeOf(row) < from) apply(row);
  const stateAtStart = Object.fromEntries([...channels].map(([name, state]) => [name, {
    connected: state.connected, targetsKnown: state.targetsKnown, targetCount: state.targets.size
  }]));
  let cursor = from;
  const accrue = at => {
    const end = Math.max(cursor, Math.min(to, at));
    const duration = end - cursor;
    if (duration <= 0) return;
    for (const state of channels.values()) {
      state[classify(state)] += duration;
      if (state.connected === true && state.targetsKnown) {
        for (const target of state.targets) state.targetMs[target] = (state.targetMs[target] ?? 0) + duration;
      }
    }
    cursor = end;
  };
  for (const row of ordered) {
    const at = timeOf(row);
    if (at < from) continue;
    accrue(at);
    apply(row);
  }
  accrue(to);
  const stateAtEnd = Object.fromEntries([...channels].map(([name, state]) => [name, {
    connected: state.connected, targetsKnown: state.targetsKnown, targetCount: state.targets.size
  }]));
  return Object.fromEntries([...channels].map(([name, state]) => [name, {
    fullMs: state.fullMs,
    partialMs: state.partialMs,
    downtimeMs: state.downtimeMs,
    unknownMs: state.unknownMs,
    targetMs: state.targetMs,
    targetCountAtEnd: state.targets.size,
    fullCoverageProven: state.fullMs > 0,
    stateAtStart: stateAtStart[name] ?? { connected: null, targetsKnown: false, targetCount: 0 },
    stateAtEnd: stateAtEnd[name] ?? { connected: null, targetsKnown: false, targetCount: 0 }
  }]));
}

export function summarizeWebsocketEvents(input, { from = null, to = null, expectedTargets = 3 } = {}) {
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
  const coverageReport = coverage(rows, start, end, expectedTargets);
  return {
    window: { from: new Date(start).toISOString(), to: new Date(end).toISOString(), durationMs: Math.max(0, end - start), parsedRows: rows.length, rows: events.length },
    events: byEvent,
    close: closeSummary,
    heartbeat: heartbeatSummary,
    subscriptions,
    targetEvents: Object.fromEntries(Object.entries(targetEvents).map(([key, value]) => [key, { ...value, signatures: value.signatures.size }])),
    backfill,
    coverage: coverageReport,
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
      fallbackHasThreeSubscriptions: (coverageReport.fallback?.fullCoverageProven ?? false),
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
