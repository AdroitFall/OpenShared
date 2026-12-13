# OpenShared Windows installer

`openshared-installer.exe` is a graphical Windows x64 installer. It opens a normal window, not a terminal.

It writes the bundled plugin package to
`%USERPROFILE%\.config\opencode\plugins\opencode-openshared\` and, when needed, a configuration file to
`%USERPROFILE%\.config\opencode\openshared.json`.

It does **not** need git, npm, Node, Bun, or .NET, and it does not download the plugin.
The executable contains the built server and TUI plugin parts. OpenCode itself must still
be installed to run OpenCode.

Download it from the [latest release](https://github.com/AdroitFall/OpenShared/releases/latest), then run it:

```powershell
.\openshared-installer.exe
```

The window has:

- **Install / update plugin** — writes the bundled plugin package. An existing `openshared.json` is kept.
- **Uninstall plugin** — removes the bundled package and an older Git entry.
- **Also remove configuration and local data when uninstalling** — optional checkbox for Uninstall.
- **Open OpenCode config folder** — opens the folder in Explorer.

The installer **does not ask for a server URL**. After installing, restart OpenCode once,
then run:

```text
/openshared
```

or open the command palette and choose **OpenShared: Configure server**. You can set or
change the server URL, token, space, and display name there at any time. Saving reloads
the plugin automatically.

## Silent mode

For scripts, `--silent` performs the action without opening the window:

```powershell
.\openshared-installer.exe --silent
.\openshared-installer.exe --silent --server "https://openshared.<id>.opentunnel.xyz" --token "<token>" --force
.\openshared-installer.exe --silent --uninstall --purge
```

Optional flags:

| Option | Meaning |
|---|---|
| `--config-dir <path>` | Override the OpenCode config directory |
| `--server <url>` | Set the server URL when creating a new config |
| `--token <token>` | Set the server token when creating a new config |
| `--space <name>` | Space name for a new config (default: `default`) |
| `--name <name>` | Display name for a new config |
| `--force` | Replace an existing `openshared.json` |
| `--uninstall` | Remove the bundled plugin files and an older Git entry |
| `--purge` | With `--uninstall`, delete local OpenShared configuration and data |

The executable is self-contained: it does not need Go, Node, Bun, .NET, git, npm, or network access at runtime. OpenCode itself must be installed to use the plugin.

Windows SmartScreen may warn because the binary is not code-signed. Choose **More info → Run anyway**.

## Build from source

Requires Go 1.26+ and, to rebuild the embedded plugin, Bun:

```powershell
.\build-installer.ps1
```

The script bundles the plugin, builds the GUI executable, and patches in the Windows manifest and icon. Or manually:

```powershell
Push-Location .\installer
$env:GOOS = "windows"
$env:GOARCH = "amd64"
$env:CGO_ENABLED = "0"
go build -trimpath -ldflags "-s -w -H windowsgui -X main.version=0.1.3" -o ..\dist\openshared-installer.exe .
go run github.com/tc-hib/go-winres@v0.3.3 patch --in winres\winres.json --no-backup ..\dist\openshared-installer.exe
Pop-Location
```

The manifest is required by the native GUI toolkit; the build script applies it automatically. You can replace `go run ...` with an installed `go-winres` command.

The output is `dist\openshared-installer.exe`. `-H windowsgui` keeps the console window hidden; the installer uses a native Win32 window.
