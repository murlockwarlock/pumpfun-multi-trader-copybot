[CmdletBinding()]
param(
    [string]$ServerConfigPath,
    [DateTimeOffset]$Since = [DateTimeOffset]::UtcNow.AddHours(-24),
    [string]$OutputPath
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
root=/opt/pr6spr-paper-copybot/shared
service=pr6spr-paper-copybot.service
sudo -n journalctl -u "$service" --since "$1" --no-pager -o cat
'@
$sinceUtc = $Since.UtcDateTime.ToString("yyyy-MM-ddTHH:mm:ss'Z'", [Globalization.CultureInfo]::InvariantCulture)
$result = Invoke-DeployReadOnlySsh -Options $sshOptions -Destination $destination -Command $command -RemoteArguments $sinceUtc
if ($result.Status -ne 'OK') { throw "SERVER_STATUS_UNKNOWN ($($result.Status), status attempts: $($result.Attempts))" }

$temp = Join-Path ([IO.Path]::GetTempPath()) ("copybot-ws-" + [guid]::NewGuid().ToString('N') + '.jsonl')
try {
    Set-Content -LiteralPath $temp -Value ([string[]]$result.Output) -Encoding utf8
    $repoRoot = Split-Path $PSScriptRoot -Parent
    $args = @((Join-Path $repoRoot 'scripts/ws-diagnostics.mjs'), '--input', $temp, '--from', $Since.UtcDateTime.ToString('o'))
    if ($OutputPath) { $args += @('--output', $OutputPath) }
    & node @args
    if ($LASTEXITCODE -ne 0) { throw "WS_DIAGNOSTIC_FAILED ($LASTEXITCODE)" }
}
finally {
    Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
}
