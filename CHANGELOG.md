# Changelog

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
