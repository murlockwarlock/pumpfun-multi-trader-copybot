[CmdletBinding()]
param([string]$ServerConfigPath)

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
python3 - <<'PY'
import hashlib, json, os, socket, ssl, time
from urllib.parse import urlparse

ENV = "/opt/pr6spr-paper-copybot/shared/bot.env"
def read_env():
    out = {}
    try:
        for line in open(ENV, encoding="utf-8"):
            line=line.strip()
            if not line or line.startswith("#") or "=" not in line: continue
            key,value=line.split("=",1)
            out[key]=value.strip().strip('"').strip("'")
    except OSError:
        pass
    return out

def error_class(exc):
    text=str(exc).lower()
    if isinstance(exc, socket.gaierror) or "name or service" in text or "nodename" in text: return "DNS_FAILURE"
    if isinstance(exc, TimeoutError) or "timed out" in text: return "TCP_TIMEOUT"
    if "refused" in text: return "CONNECTION_REFUSED"
    if "certificate" in text or "tls" in text or "ssl" in text: return "TLS_FAILURE"
    return "NETWORK_FAILURE"

def endpoint(role, raw):
    parsed=urlparse(raw)
    host=parsed.hostname
    port=parsed.port or 443
    result={"role":role,"scheme":parsed.scheme,"host":host,"port":port,
            "hostFingerprint":hashlib.sha256((host or "").encode()).hexdigest()[:16],
            "queryPresent":bool(parsed.query),"dns":{},"tcp":{},"tls":{},"upgrade":{}}
    if parsed.scheme != "wss" or not host:
        result["error"]="INVALID_WSS_ENDPOINT"
        return result
    addresses={}
    try:
        infos=socket.getaddrinfo(host,port,0,socket.SOCK_STREAM)
        for family,_,_,_,sockaddr in infos:
            addresses.setdefault("IPv4" if family==socket.AF_INET else "IPv6",[])
            if sockaddr[0] not in addresses["IPv4" if family==socket.AF_INET else "IPv6"]:
                addresses["IPv4" if family==socket.AF_INET else "IPv6"].append(sockaddr[0])
        result["dns"]={"ok":bool(addresses),"families":{k:len(v) for k,v in addresses.items()},"error":None}
    except Exception as exc:
        result["dns"]={"ok":False,"families":{},"errorClass":error_class(exc)}
    for family_name, family in (("IPv4",socket.AF_INET),("IPv6",socket.AF_INET6)):
        addrs=addresses.get(family_name,[])
        tcp={"attempted":len(addrs),"succeeded":0,"errors":{}}
        for address in addrs[:3]:
            sock=None
            try:
                sock=socket.socket(family,socket.SOCK_STREAM); sock.settimeout(3); sock.connect((address,port)); tcp["succeeded"]+=1
            except Exception as exc:
                cls=error_class(exc); tcp["errors"][cls]=tcp["errors"].get(cls,0)+1
            finally:
                if sock: sock.close()
        result["tcp"][family_name]=tcp
    sock=None
    try:
        sock=socket.create_connection((host,port),3)
        context=ssl.create_default_context()
        tls=context.wrap_socket(sock,server_hostname=host)
        result["tls"]={"ok":True,"version":tls.version()}
        path=parsed.path or "/"
        if parsed.query: path += "?" + parsed.query
        key="dGhlIHNhbXBsZSBub25jZQ=="
        request=(f"GET {path} HTTP/1.1\r\nHost: {host}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: {key}\r\nUser-Agent: copybot-readonly-probe\r\n\r\n").encode()
        tls.settimeout(5); tls.sendall(request); data=tls.recv(4096)
        head=data.split(b"\r\n\r\n",1)[0].decode("latin1","replace"); lines=head.split("\r\n")
        status=int(lines[0].split()[1]) if len(lines[0].split())>1 else None
        headers={}
        for line in lines[1:]:
            if ":" in line:
                k,v=line.split(":",1); headers[k.lower().strip()]=v.strip()
        result["upgrade"]={"responseReceived":True,"statusCode":status,
          "accepted":status==101 and headers.get("upgrade","").lower()=="websocket",
          "authDenied":status in (401,403),"rateLimited":status==429,
          "retryAfterPresent":"retry-after" in headers,
          "rateLimitHeadersPresent":any(k.startswith("x-ratelimit") or k.startswith("ratelimit") for k in headers)}
        tls.close()
    except Exception as exc:
        result["tls"]={"ok":False,"errorClass":error_class(exc)} if not result.get("tls") else result["tls"]
        result["upgrade"]={"responseReceived":False,"errorClass":error_class(exc)}
        if sock:
            try: sock.close()
            except Exception: pass
    return result

env=read_env()
results=[]
for role,key in (("primary","RPC_WS_URL"),("fallback","RPC_FALLBACK_WS_URL")):
    raw=env.get(key,"")
    results.append(endpoint(role,raw) if raw else {"role":role,"configured":False})
print(json.dumps({"checkedAt":time.strftime("%Y-%m-%dT%H:%M:%SZ",time.gmtime()),"readOnly":True,"endpoints":results},separators=(",",":")))
PY
'@
$result = Invoke-DeployReadOnlySsh -Options $sshOptions -Destination $destination -Command $command
if ($result.Status -ne 'OK') { throw "SERVER_STATUS_UNKNOWN ($($result.Status), status attempts: $($result.Attempts))" }
$result.Output
