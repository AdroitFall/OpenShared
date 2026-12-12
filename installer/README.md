# OpenShared Windows installer

The installer writes a bundled plugin file to
`%USERPROFILE%\.config\opencode\plugins\openshared.js` and the configuration to
`%USERPROFILE%\.config\opencode\openshared.json`.

It does **not** need git, npm, Node, Bun, or .NET, and it does not download the plugin.
The executable contains the built plugin. `opencode` itself must still be installed
to run OpenCode; the installer only uses it to remove an older Git-installed copy
if one exists.

Download it from the [latest release](https://github.com/AdroitFall/OpenShared/releases/latest), then run it:

```powershell
.\openshared-installer.exe
```

It prompts for:

- server URL (`http://127.0.0.1:8787`, `https://...`, `wss://...`)
- server token
- space (default `default`)
- display name (default computer name)

For unattended installs:

```powershell
.\openshared-installer.exe `
  --server "https://openshared.<id>.opentunnel.xyz" `
  --token "<token>" `
  --space "default" `
  --name "my-desktop" `
  --force `
  --no-pause
```

Other options:

| Option | Meaning |
|---|---|
| `--config-dir <path>` | Override the OpenCode config directory |
| `--force` | Replace an existing `openshared.json` |
| `--uninstall` | Remove the plugin file and an older Git entry |
| `--purge` | With `--uninstall`, delete local OpenShared configuration and data |
| `--no-pause` | Do not wait for Enter before exiting |

The executable is self-contained: it does not need Go, Node, Bun, .NET, git, npm, or network access at runtime. OpenCode itself must be installed to use the plugin.

Windows SmartScreen may warn because the binary is not code-signed. Choose **More info → Run anyway**.

## Build from source

Requires Go 1.22+:

```powershell
.\build-installer.ps1
```

or:

```powershell
$env:GOOS = "windows"
$env:GOARCH = "amd64"
$env:CGO_ENABLED = "0"
go build -trimpath -ldflags "-s -w -X main.version=0.1.1" -o dist\openshared-installer.exe .\installer
```

The output is `dist\openshared-installer.exe`.
