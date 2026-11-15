import fs from "node:fs";
import { readJsonl, filterNewShadowTrades } from "./copybot-analytics.mjs";

const value = flag => {
  const index = process.argv.indexOf(flag);
  return index < 0 ? null : process.argv[index + 1];
};
const input = value("--input");
const since = value("--since");
const until = value("--until") ?? new Date().toISOString();
const runId = value("--run-id");
const sourceName = value("--source");
if (!input || !since) throw new Error("Usage: shadow-monitor-summary.mjs --input JSONL --since ISO --run-id RUN [--until ISO] [--source NAME]");
const rows = readJsonl(input);
const trades = filterNewShadowTrades(rows, { since, until, runId, sourceName });
const result = {
  status: runId ? "OK" : "UNKNOWN_NO_RUN_ID",
  since,
  until,
  runId: runId ?? null,
  sourceName: sourceName ?? null,
  historicalRowsExcluded: rows.filter(row => row.type === "SHADOW_SELL").length - trades.length,
  trades,
  netSol: trades.length ? trades.reduce((sum, row) => sum + row.pnlSol, 0) : null
};
const output = value("--output");
if (output) fs.writeFileSync(output, JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result, null, 2));
