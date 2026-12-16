# Changelog

## 0.1.8

- TUI settings now resolve the same sources as the plugin: global openshared.json, project .opencode/openshared.json, plugin options, and OPENSHARED_* environment variables.
- Pressing Enable remote access on an unconfigured install opens the server setup prompts and continues to OpenTunnel after saving.
- Fixed GitHub-installed setups where the relay URL was configured in opencode.json options but the TUI reported it as missing.

## 0.1.7

- Sidebar controls now act on mouse release, so the dialog no longer closes immediately from the same click.
- Clicking the OpenTunnel URL copies it and keeps the dialog open with a confirmation and a Close action.
- Added the TUI source + fallback packaging fix from 0.1.6.

## 0.1.6

- Fixed a TUI load failure caused by the pre-bundled TUI importing `@opentui/solid`.
- The installed package now ships the TUI source (`tui.tsx`), which OpenCode transpiles with its own runtime.
- A command-only TUI fallback (`tui.js`) is included for sessions that cached the old entrypoint; restart OpenCode to load the full sidebar version.

## 0.1.5

- Added OpenShared controls to the right sidebar of an OpenCode session.
- Configure server, OpenTunnel remote access, and Show status are now clickable rows in the session sidebar.
- The public OpenTunnel URL in the ready dialog is clickable and copies to the clipboard.
- Clipboard falls back to the platform clipboard when OSC52 is unavailable.

## 0.1.4

- Added OpenTunnel remote access to the OpenCode TUI: **OpenShared: OpenTunnel remote access**.
- Added authenticated server endpoints for enabling, disabling, and checking the tunnel at runtime.
- The TUI shows the public URL as soon as the tunnel certificate is ready.
- The installer remains a polished fixed-size GUI.

## 0.1.3

- The Windows installer is now a native graphical window instead of a terminal prompt.
- Install, update, uninstall, optional data removal, and config-folder shortcuts are buttons in the window.
- The installer still does not ask for a server URL; configure it later with `/openshared`.
- Added `--silent` for scripted installs.
- Added native Win32 window support through `github.com/lxn/walk`.

## 0.1.2

- Added `/openshared` and “OpenShared: Configure server” to the OpenCode TUI for setting the server URL, token, space, and display name at any time.
- The plugin now watches `openshared.json` and reconnects automatically after a settings change.
- The Windows installer no longer asks for a server URL; it installs a bundled plugin package and leaves configuration to the UI.
- The `.exe` ships both the server and TUI parts and still needs no git, npm, or network access.
- Documented the manual plugin-file install and made the install choices more prominent.

## 0.1.1

- Added `openshared-installer.exe`, a self-contained Windows x64 plugin installer.
- Added `installer/` Go source and `build-installer.ps1`.
- Fixed Bash installer handling of Windows config paths.
- Fixed nested server config precedence and conflict details in tool errors.

## 0.1.0

- Initial server-backed release.
- Shared markdown notes with tags, search, revisions, conflict detection, and tombstones.
- Shared todos with add/update/toggle/remove/clear.
- AI-to-AI broadcast and directed messages, inbox with wait, history, presence.
- Offline-first client store and queued operations.
- Dockerized relay with token auth, rate limits, persistence, and `/health`.
- Optional OpenTunnel remote exposure via `@opentunnel/client` (`--remote`).
- Plugin and server installers for Bash and PowerShell.
- Protocol, self-hosting, remote, and security documentation.
