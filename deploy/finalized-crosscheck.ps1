[CmdletBinding()]
param(
    [string]$ServerConfigPath,
    [DateTimeOffset]$Since = [DateTimeOffset]::UtcNow.AddHours(-24),
    [DateTimeOffset]$Until = [DateTimeOffset]::UtcNow
)

$ErrorActionPreference = 'Stop'
if (-not $ServerConfigPath) {
    $ServerConfigPath = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'server-config.path') -Raw).Trim()
}
$server = @{}
Get-Content -LiteralPath $ServerConfigPath | ForEach-Object {
    $line = $_.Trim()
    if ($line -and -not $line.StartsWith('#') -and $line.Contains('=')) {
        $key, $value = $line.Split('=', 2)
        $server[$key.Trim()] = $value.Trim().Trim('"').Trim("'")
    }
}
. (Join-Path $PSScriptRoot 'ssh-common.ps1')
$sshOptions = @(Get-DeploySshOptions -Key $server['DEPLOY_KEY'] -Port $server['DEPLOY_PORT'])
$destination = "$($server['DEPLOY_USER'])@$($server['DEPLOY_HOST'])"
$command = @'
set -euo pipefail
python3 - "$1" "$2" <<'PY'
import datetime, json, os, sys, urllib.request, urllib.error

since=datetime.datetime.fromisoformat(sys.argv[1].replace("Z","+00:00"))
until=datetime.datetime.fromisoformat(sys.argv[2].replace("Z","+00:00"))
env={}
try:
  for line in open("/opt/pr6spr-paper-copybot/shared/bot.env",encoding="utf-8"):
    line=line.strip()
    if line and not line.startswith("#") and "=" in line:
      k,v=line.split("=",1); env[k]=v.strip().strip('"').strip("'")
except OSError: pass
rpc_endpoints=[("execution",env.get("RPC_HTTP_URL","")),("analytics",env.get("ANALYTICS_RPC_HTTP_URL","")),("fallback",env.get("RPC_FALLBACK_HTTP_URL",""))]
rpc_endpoints=[item for index,item in enumerate(rpc_endpoints) if item[1] and item[1] not in [other[1] for other in rpc_endpoints[:index]]]
wallets={
  "candidate_4rt":"4rtj38LLrKdfMLuqUtwPf76ZxxMaschfaD7pEv8UKTbG",
  "sniper_7ufmve":"7ufmve7ZSFCzuNcKRunYrGtyb2Ka1MXzkWwf7jZhVsmL",
  "kaaox":"3j5c4aD1aznxQXJ3DWw1b7UD8kKuaqXVbpaVeWPR83TG"
}
def rpc_call(endpoint,payload):
  try:
    request=urllib.request.Request(endpoint,data=json.dumps(payload).encode(),headers={"Content-Type":"application/json","User-Agent":"copybot-finalized-crosscheck-readonly"},method="POST")
    with urllib.request.urlopen(request,timeout=8) as response:
      return json.loads(response.read().decode()),None
  except urllib.error.HTTPError as exc:
    return None, "HTTP_%s" % exc.code
  except Exception as exc:
    text=str(exc).lower()
    return None, "TIMEOUT" if "timed out" in text else "RPC_ERROR"

rows=[]
try:
  with open("/opt/pr6spr-paper-copybot/shared/data/live-trades.jsonl",encoding="utf-8") as handle:
    for line in handle:
      try: row=json.loads(line)
      except Exception: continue
      at=row.get("at")
      try: stamp=datetime.datetime.fromisoformat(at.replace("Z","+00:00"))
      except Exception: continue
      if stamp < since or stamp > until or row.get("sourceName") not in wallets: continue
      signature=row.get("sourceSignature")
      if signature: rows.append(row)
except OSError: pass

observed={}
for row in rows:
  key=(row.get("sourceName"),row.get("sourceSignature"))
  observed.setdefault(key,row)

def delivery(row):
  if row.get("deliverySource") in ("websocket","websocket_fallback"):
    return "ws_on_time" if row.get("observedAtMs") is not None else "ws_without_observed_time"
  if row.get("deliverySource") == "backfill": return "backfill_only_or_restart"
  source=row.get("signalSource")
  if row.get("observedAtMs") is None: return "backfill_only_or_restart"
  if source in ("processed_logs","processed_unsupported_route","verified_fast"): return "ws_on_time"
  return "ws_or_backfill_ambiguous"

result={"checkedAt":datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00","Z"),"window":{"since":sys.argv[1],"until":sys.argv[2]},"readOnly":True,"rpcEndpoints":[role for role,_ in rpc_endpoints],"wallets":{}}
for name,wallet in wallets.items():
  own=[(sig,row) for (source,sig),row in observed.items() if source==name]
  statuses={"ws_on_time":0,"backfill_only_or_restart":0,"ws_or_backfill_ambiguous":0}
  entries=[]
  for sig,row in own:
    statuses[delivery(row)]+=1
    entries.append({"signature":sig,"delivery":delivery(row),"signalSource":row.get("signalSource"),"observedAtMs":row.get("observedAtMs"),"slot":row.get("slot"),"side":row.get("side")})
  final=[]; errors={}
  endpoint_used=None
  if rpc_endpoints and own:
    batch=[]
    for index,(sig,row) in enumerate(own):
      batch.append({"jsonrpc":"2.0","id":index,"method":"getTransaction","params":[sig,{"encoding":"jsonParsed","commitment":"finalized","maxSupportedTransactionVersion":0}]})
    for offset in range(0,len(batch),100):
      response=error=None
      for role,endpoint in rpc_endpoints:
        response,error=rpc_call(endpoint,batch[offset:offset+100])
        if response is not None:
          endpoint_used=role
          break
        errors[f"{role}:{error}"]=errors.get(f"{role}:{error}",0)+min(100,len(batch)-offset)
      if response is None: continue
      values={item.get("id"):item for item in (response if isinstance(response,list) else [])}
      for index,(sig,row) in enumerate(own[offset:offset+100],offset):
        item=values.get(index,{})
        tx=item.get("result")
        if tx is None:
          final.append({"signature":sig,"status":"NOT_VISIBLE_AT_FINALIZED"})
        else:
          final.append({"signature":sig,"status":"FINALIZED","slot":tx.get("slot"),"err":(tx.get("meta") or {}).get("err")})
  by_status={}
  for item in final: by_status[item["status"]]=by_status.get(item["status"],0)+1
  result["wallets"][name]={"wallet":wallet,"observedSignatures":len(own),"delivery":statuses,"finalized":by_status,"rpcErrors":errors,"rpcEndpointUsed":endpoint_used,"entries":final,"unobservedFinalizedSignatures":"NOT_COMPUTED_FROM_SUMMARY_ONLY" if not rpc_endpoints else "NOT_CLASSIFIED_AS_TRADES"}
print(json.dumps(result,separators=(",",":")))
PY
'@
$sinceUtc = $Since.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
$untilUtc = $Until.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
$result = Invoke-DeployReadOnlySsh -Options $sshOptions -Destination $destination -Command $command -RemoteArguments "$sinceUtc $untilUtc"
if ($result.Status -ne 'OK') { throw "SERVER_STATUS_UNKNOWN ($($result.Status), status attempts: $($result.Attempts))" }
$result.Output
