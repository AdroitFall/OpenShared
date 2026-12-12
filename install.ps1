param(
  [string]$Server = "",
  [string]$Token = "",
  [string]$Space = "default",
  [string]$Name = $env:COMPUTERNAME,
  [switch]$Local,
  [switch]$Force,
  [switch]$Uninstall,
  [switch]$Purge
)

$ErrorActionPreference = "Stop"
$Spec = "github:AdroitFall/OpenShared#main::path:plugin"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path

if (-not (Get-Command opencode -ErrorAction SilentlyContinue)) {
  throw "opencode is not on PATH. Install OpenCode first: https://opencode.ai/docs/"
}

$ConfigDir = $env:OPENSHARED_CONFIG_DIR
if (-not $ConfigDir) {
  try { $ConfigDir = (& opencode debug paths config 2>$null | Select-Object -First 1).Trim() } catch { }
}
if (-not $ConfigDir) { $ConfigDir = Join-Path $HOME ".config\opencode" }
New-Item -ItemType Directory -Force -Path $ConfigDir | Out-Null

if ($Uninstall) {
  & opencode plugin remove $Spec 2>$null | Out-Null
  if ($Purge) {
    Remove-Item -Recurse -Force (Join-Path $ConfigDir "openshared") -ErrorAction SilentlyContinue
    Remove-Item -Recurse -Force (Join-Path $ConfigDir "plugins\opencode-openshared") -ErrorAction SilentlyContinue
    Write-Host "Removed the plugin entry and local OpenShared data."
  } else {
    Write-Host "Removed the plugin entry. Local data in $(Join-Path $ConfigDir 'openshared') was kept (use -Purge to remove it)."
  }
  exit 0
}

if ($Local) {
  $Dest = Join-Path $ConfigDir "plugins\opencode-openshared"
  Remove-Item -Recurse -Force $Dest -ErrorAction SilentlyContinue
  New-Item -ItemType Directory -Force -Path $Dest | Out-Null
  Copy-Item -Recurse -Force (Join-Path $Root "plugin\*") $Dest
  if (Get-Command bun -ErrorAction SilentlyContinue) {
    Push-Location $Dest
    try { & bun install --production } finally { Pop-Location }
  } elseif (Get-Command npm -ErrorAction SilentlyContinue) {
    Push-Location $Dest
    try { & npm install --omit=dev } finally { Pop-Location }
  } else {
    Write-Warning "Neither bun nor npm was found; @opencode/plugin could not be installed in the copied plugin."
  }
  Write-Host "Installed the local plugin into $Dest (auto-discovered)."
} else {
  & opencode plugin add $Spec
}

$ConfigFile = Join-Path $ConfigDir "openshared.json"
if ((Test-Path $ConfigFile) -and -not $Force) {
  Write-Host "Keeping the existing $ConfigFile (use -Force to replace it)."
} else {
  $config = [ordered]@{
    mode = "server"
    space = $Space
    displayName = $Name
    server = [ordered]@{ url = $Server; token = $Token }
    syncSeconds = 15
    messageRetention = 500
    logLevel = "info"
  }
  [System.IO.File]::WriteAllText($ConfigFile, ($config | ConvertTo-Json -Depth 5))
  Write-Host "Wrote $ConfigFile"
}

Write-Host ""
if (-not $Server -or -not $Token) {
  Write-Host "Restart OpenCode once, then run /openshared to set the server URL and token."
  Write-Host "You can change them at any time with /openshared or the command palette."
} else {
  Write-Host "Restart OpenCode or run /reload; you can change the server later with /openshared."
}
