# Setup troubleshooting

Known setup issues and their fixes.

## The TUI says `Cannot find package '@opentui/solid'`

Affected **0.1.5 and earlier**.

The installer used to ship a pre-bundled `tui.js` that imported a package OpenCode does not expose to bundled local TUI entries.

Fixed in **0.1.6**: the package ships `tui.tsx` source (OpenCode transpiles it) plus a command-only `tui.js` fallback.

**Do this:** install 0.1.7 or later, fully quit OpenCode, and reopen it. `opencode reload` does not replace an already-loaded TUI entrypoint.

## TUI commands or sidebar are missing after an update

Fully quit and reopen OpenCode. The TUI caches the plugin entrypoint for the lifetime of the TUI process.

Verify the installed package:

```bash
opencode plugin list
```

It should list `openshared` with source `...\plugins\opencode-openshared`.

## The installer opens maximized or the layout looks stretched

Affected **0.1.3**.

Fixed in **0.1.4+**: the installer is a fixed **760×560** native window, with maximize/resize disabled and a forced normal placement.

## Clicking a button or link closes the dialog immediately

Affected **0.1.5 and 0.1.6**.

Fixed in **0.1.7**: sidebar actions run on mouse release, the OpenTunnel dialog stays open, clicking the URL copies it, and a **Close** action was added.

## Enable remote access says “set the server URL first” 

Affected **0.1.7 and earlier** on GitHub-installed plugins.

The TUI only read the global `openshared.json`. If the relay URL and token were set in `opencode.json` plugin options, a project config, or environment variables, the server plugin connected but the TUI thought no URL was configured.

Fixed in **0.1.8**: the TUI resolves global config, project config, plugin options, and `OPENSHARED_*` variables. If none are set, choosing **Enable remote access** now opens the server URL/token prompts and continues to OpenTunnel after saving.

## OpenTunnel does not become ready

- Confirm the relay URL and token with `/openshared`.
- The relay host needs outbound HTTPS/WSS access for certificate issuance.
- Check the relay logs:
  ```bash
  docker compose logs --tail=200
  ```
- Check `GET /health`; `tunnel.state` should move from `connecting` to `ready`.
- The ready dialog shows the public URL. Click it to copy.

## The clipboard does not work

The TUI first uses OSC52. If that is unavailable it uses `clip.exe` on Windows or `pbcopy` on macOS. Some terminals disable clipboard access; select the URL text manually in that case.

## “invalid token” or 401 from the relay

The token in `openshared.json` must match `OPENSHARED_TOKEN` on the server.

```bash
cd server
grep OPENSHARED_TOKEN .env
```

After changing it, restart the server and run `/openshared` to update the plugin.

## Manual setup

See the main [README](../README.md#install-the-plugin) for:

- the Windows `.exe`
- one-command installers
- copying the plugin files yourself
- running the relay with Docker or bare Node
