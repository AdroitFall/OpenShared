$ErrorActionPreference = "Stop"
$Root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $Root

if (-not (Get-Command go -ErrorAction SilentlyContinue)) {
  throw "Go 1.22+ is required to build the installer. Download it from https://go.dev/dl/"
}

New-Item -ItemType Directory -Force -Path (Join-Path $Root "dist") | Out-Null
$EmbeddedDir = Join-Path $Root "installer\embedded"
New-Item -ItemType Directory -Force -Path $EmbeddedDir | Out-Null
$ServerBundle = Join-Path $EmbeddedDir "server.js"
$TuiBundle = Join-Path $EmbeddedDir "tui.js"

if (Get-Command bun -ErrorAction SilentlyContinue) {
  bun build (Join-Path $Root "plugin\src\index.ts") --target=node --format=esm --minify --outfile $ServerBundle
  if ($LASTEXITCODE -ne 0) { throw "bun build (server) failed" }
  bun build (Join-Path $Root "plugin\src\tui.ts") --target=node --format=esm --minify --external "@opencode/plugin/tui" --outfile $TuiBundle
  if ($LASTEXITCODE -ne 0) { throw "bun build (TUI) failed" }
  Write-Host "Bundled plugin: $ServerBundle"
  Write-Host "Bundled TUI:    $TuiBundle"
} elseif (-not (Test-Path $ServerBundle) -or -not (Test-Path $TuiBundle)) {
  throw "The checked-in plugin bundles are missing and Bun is not installed. Install Bun or restore installer/embedded/server.js and tui.js."
}

$env:GOOS = "windows"
$env:GOARCH = "amd64"
$env:CGO_ENABLED = "0"

Push-Location (Join-Path $Root "installer")
try {
  go build -trimpath -ldflags "-s -w -X main.version=0.1.2" -o (Join-Path $Root "dist\openshared-installer.exe") .
  if ($LASTEXITCODE -ne 0) { throw "go build failed" }
} finally {
  Pop-Location
}

$file = Get-Item (Join-Path $Root "dist\openshared-installer.exe")
$hash = (Get-FileHash $file.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
Write-Host ""
Write-Host "Built $($file.FullName)"
Write-Host "Size:   $([math]::Round($file.Length / 1MB, 2)) MiB"
Write-Host "SHA256: $hash"
