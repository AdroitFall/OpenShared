# Changelog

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
