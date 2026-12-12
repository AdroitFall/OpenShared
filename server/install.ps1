param(
  [switch]$Remote,
  [string]$OpenTunnelApi = "",
  [int]$HostPort = 0,
  [string]$Token = "",
  [switch]$NoBuild,
  [switch]$Update,
  [switch]$Uninstall,
  [switch]$Purge,
  [switch]$Logs
)

$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw "Docker is required. Install Docker Desktop or Docker Engine first."
}

$script:UsePlugin = $false
try {
  & docker compose version *> $null
  if ($LASTEXITCODE -eq 0) { $script:UsePlugin = $true }
} catch { }

if (-not $script:UsePlugin -and -not (Get-Command docker-compose -ErrorAction SilentlyContinue)) {
  throw "Docker Compose v2 is required (docker compose)."
}

function Invoke-Compose {
  param([string[]]$Arguments)
  if ($script:UsePlugin) { & docker compose @Arguments } else { & docker-compose @Arguments }
  if ($LASTEXITCODE -ne 0) { throw "docker compose failed with exit code $LASTEXITCODE" }
}

$EnvFile = Join-Path $Root ".env"
if (-not (Test-Path $EnvFile)) { New-Item -ItemType File -Path $EnvFile | Out-Null }

function Get-EnvValue([string]$Key) {
  $line = Get-Content $EnvFile | Where-Object { $_ -match "^$([regex]::Escape($Key))=" } | Select-Object -Last 1
  if ($line) { return $line.Substring($Key.Length + 1) }
  return ""
}

function Set-EnvValue([string]$Key, [string]$Value) {
  $lines = @()
  if (Test-Path $EnvFile) { $lines = @(Get-Content $EnvFile) }
  $found = $false
  $lines = $lines | ForEach-Object {
    if ($_ -match "^$([regex]::Escape($Key))=") { $found = $true; "$Key=$Value" } else { $_ }
  }
  if (-not $found) { $lines += "$Key=$Value" }
  [System.IO.File]::WriteAllLines($EnvFile, [string[]]$lines)
}

if (-not (Get-EnvValue "OPENSHARED_TOKEN")) { Set-EnvValue "OPENSHARED_TOKEN" "" }
if (-not (Get-EnvValue "OPENSHARED_HOST_PORT")) { Set-EnvValue "OPENSHARED_HOST_PORT" "8787" }
if (-not (Get-EnvValue "OPENSHARED_TUNNEL")) { Set-EnvValue "OPENSHARED_TUNNEL" "off" }

if (-not $Token) { $Token = Get-EnvValue "OPENSHARED_TOKEN" }
if (-not $Token -or $Token -eq "replace-with-a-long-random-token") {
  $bytes = New-Object byte[] 32
  [System.Security.Cryptography.RandomNumberGenerator]::Fill($bytes)
  $Token = ($bytes | ForEach-Object { $_.ToString("x2") }) -join ""
  Set-EnvValue "OPENSHARED_TOKEN" $Token
}

if ($HostPort -gt 0) { Set-EnvValue "OPENSHARED_HOST_PORT" "$HostPort" }
if ($Remote) { Set-EnvValue "OPENSHARED_TUNNEL" "opentunnel" }
if ($OpenTunnelApi) { Set-EnvValue "OPENSHARED_TUNNEL_API" $OpenTunnelApi }

if ($Uninstall) {
  if ($Purge) { Invoke-Compose -Arguments @("down", "-v") } else { Invoke-Compose -Arguments @("down") }
  Write-Host "Stopped OpenShared. Data volume was $(if ($Purge) { 'removed' } else { 'kept' })."
  exit 0
}

if ($Logs) {
  Invoke-Compose -Arguments @("logs", "-f", "--tail=200")
  exit 0
}

if ($Update) {
  Invoke-Compose -Arguments @("build", "--pull")
  Invoke-Compose -Arguments @("up", "-d")
} elseif ($NoBuild) {
  Invoke-Compose -Arguments @("up", "-d")
} else {
  Invoke-Compose -Arguments @("up", "-d", "--build")
}

$Port = Get-EnvValue "OPENSHARED_HOST_PORT"
if (-not $Port) { $Port = "8787" }
$Health = "http://127.0.0.1:$Port/health"
$healthData = $null
for ($i = 0; $i -lt 120; $i++) {
  try {
    $healthData = Invoke-RestMethod -Uri $Health -TimeoutSec 3
    break
  } catch { Start-Sleep -Seconds 1 }
}
if (-not $healthData) { throw "The server did not become healthy. Check: docker compose logs --tail=200" }

$TunnelUrl = ""
if ((Get-EnvValue "OPENSHARED_TUNNEL") -eq "opentunnel") {
  Write-Host "Waiting for the OpenTunnel certificate and route (up to 3 minutes) ..."
  for ($i = 0; $i -lt 180; $i++) {
    try {
      $healthData = Invoke-RestMethod -Uri $Health -TimeoutSec 3
      if ($healthData.tunnel.url) { $TunnelUrl = $healthData.tunnel.url; break }
    } catch { }
    Start-Sleep -Seconds 1
  }
  if (-not $TunnelUrl) {
    throw "The OpenTunnel route is not ready. Check: docker compose logs --tail=200. The relay is still available at http://127.0.0.1:$Port."
  }
}

$PluginUrl = if ($TunnelUrl) { $TunnelUrl } else { "http://127.0.0.1:$Port" }
Write-Host ""
Write-Host "OpenShared server is running."
Write-Host "  local health:  $Health"
Write-Host "  server URL:    $PluginUrl"
Write-Host "  token:         $Token"
Write-Host ""
Write-Host "Plugin configuration ($HOME\.config\opencode\openshared.json):"
Write-Host (@{
  mode = "server"
  space = "default"
  displayName = $env:COMPUTERNAME
  server = @{ url = $PluginUrl; token = $Token }
} | ConvertTo-Json -Depth 5)
Write-Host ""
Write-Host "Or run the plugin installer:"
Write-Host "  .\install.ps1 -Server `"$PluginUrl`" -Token `"$Token`""
