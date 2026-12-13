# Remote access with OpenTunnel

OpenCode's `opencode pair --remote` exposes the OpenCode server through [OpenTunnel](https://github.com/anomalyco/opentunnel), a blind TLS tunnel. OpenShared's `--remote` option uses the **same OpenTunnel service and SDK**, but it exposes the OpenShared relay instead of the OpenCode API.

They are independent:

- `opencode pair --remote` → your OpenCode server (web/app pairing).
- `./server/install.sh --remote` → the OpenShared relay.

You can use one, both, or neither.

## Enable from the OpenCode TUI

With the relay URL and token configured, use the **OpenShared** rows in the right sidebar of a session, or open the command palette and choose **OpenShared: OpenTunnel remote access**. Select **Enable remote access**. The command calls the relay's authenticated `/api/tunnel` endpoint, waits for the certificate, and shows the public URL; click the URL to copy it. **Disable remote access** closes the route again.

This is the same OpenTunnel system, controlled at runtime; the server does not need a restart.

The command calls:

```text
GET    /api/tunnel
POST   /api/tunnel
DELETE /api/tunnel
```

with `Authorization: Bearer <OPENSHARED_TOKEN>`. `POST` returns `connecting`; the TUI polls until `ready` and shows the URL. The server's `/health` exposes the same status without authentication.

## Enable at server startup

```bash
cd server
./install.sh --remote
```

The installer sets:

```env
OPENSHARED_TUNNEL=opentunnel
OPENSHARED_TUNNEL_ROUTE=openshared
```

and restarts the container. On startup the server calls `@opentunnel/client` in-process:

```ts
const client = create()
const connection = await client.tunnel.connect({
  routes: { openshared: "127.0.0.1:8787" },
})
// connection.urls.openshared  ->  https://openshared.<id>.opentunnel.xyz
```

`/health` reports `tunnel.state` and `tunnel.url`. The installer waits for the certificate and prints a plugin configuration with the public URL.

Self-hosted OpenTunnel:

```bash
./install.sh --remote --opentunnel-api https://tunnel.example.com
```

or:

```env
OPENSHARED_TUNNEL_API=https://tunnel.example.com
```

The SDK writes its tunnel identity under `$XDG_DATA_HOME/opentunnel/`. In Docker, `XDG_DATA_HOME=/data`, so the URL stays stable across restarts as long as the `openshared-data` volume exists. Deleting the volume loses the identity and creates a new URL.

## Why the SDK instead of the CLI?

The OpenTunnel CLI ships prebuilt binaries for Linux and macOS. The TypeScript SDK runs on Node and Bun and is used inside the server process, so:

- it works in the Docker image on any host, including Windows;
- there is no extra binary to install;
- the tunnel starts and stops with the server;
- the public URL is available through `/health` for installers and monitoring.

The CLI still works as a manual alternative on Linux/macOS:

```bash
opentunnel route add 8787 --name openshared
opentunnel route list
```

## Security

- OpenTunnel is a blind TLS tunnel: the relay does not see plaintext or your certificate private key.
- The route URL is hard to guess but **is not authentication**. Anyone with the URL can reach the relay, so the OpenShared token is mandatory.
- Use a 32-byte random token. Rotate it by editing `OPENSHARED_TOKEN`, restarting the container, and updating the plugin config.
- The tunnel exposes only the relay's HTTP/WS surface (`/`, `/health`, `/ws`), not your filesystem or OpenCode API.
- Rate limits, payload caps, auth timeout, and connection limits apply to tunnel traffic the same as local traffic.
- If you do not want internet exposure, use a LAN binding or a private reverse proxy instead.

## Troubleshooting

```bash
curl -s http://127.0.0.1:8787/health | jq .tunnel
docker compose logs -f --tail=200
```

- `state: connecting` for more than a few minutes — certificate issuance or DNS is delayed; check outbound HTTPS/WSS access.
- `state: error` — the log includes the OpenTunnel error. Common causes: blocked outbound network, invalid `OPENSHARED_TUNNEL_API`, or a route conflict with another process.
- `state: ready` but clients cannot connect — check that the plugin uses `https://` or `wss://` with the exact hostname and that the token matches.
- URL changed — the data volume or the OpenTunnel identity was lost.
