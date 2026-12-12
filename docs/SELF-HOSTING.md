# Self-hosting the OpenShared relay

The relay is a small Node/TypeScript WebSocket server. It stores one JSON file per room and has no database.

## Requirements

- Docker + Compose v2 (recommended), or Node 22+ / Bun 1.4+ for a bare install.
- A long random token.
- Persistent storage for `/data` if you care about notes and tunnel identity.

## Docker Compose

```bash
cd server
cp .env.example .env
# edit OPENSHARED_TOKEN
docker compose up -d --build
```

Check it:

```bash
curl -s http://127.0.0.1:8787/health | jq
docker compose logs -f --tail=100
```

The default mapping is `127.0.0.1:8787:8787`. To serve a LAN, change it to `"8787:8787"` and open the port in your firewall. To serve the internet, prefer [OpenTunnel](REMOTE.md) or a TLS reverse proxy rather than exposing plain HTTP.

### Upgrade

```bash
cd server
git pull
./install.sh --update
```

The named volume `openshared-data` survives rebuilds. The tunnel URL also survives if the volume survives.

### Backup

The room files are plain JSON:

```bash
docker run --rm -v openshared-data:/data -v "$PWD":/backup alpine \
  tar czf /backup/openshared-backup.tgz -C /data .
```

Restore into a fresh volume the same way with `tar xzf`.

### Uninstall

```bash
./install.sh --uninstall          # stop and remove the container, keep data
./install.sh --uninstall --purge  # also delete the data volume
```

## Bare Node / Bun

```bash
cd server
bun install --frozen-lockfile
bun run build
OPENSHARED_TOKEN="$(openssl rand -hex 32)" node dist/index.js
```

Or with an env file:

```bash
cp .env.example .env
node --env-file=.env dist/index.js
```

## Environment reference

| Variable | Default | Meaning |
|---|---|---|
| `OPENSHARED_TOKEN` | — | Required unless `OPENSHARED_ALLOW_INSECURE=1`. |
| `OPENSHARED_ALLOW_INSECURE` | `false` | Local development only: accept connections without a token. |
| `OPENSHARED_HOST` | `0.0.0.0` | Listen address inside the process. |
| `OPENSHARED_PORT` | `8787` | Listen port inside the process/container. |
| `OPENSHARED_HOST_PORT` | `8787` | Compose only: published host port. |
| `OPENSHARED_DATA_DIR` | `./data` | Room JSON and other persistent state. |
| `OPENSHARED_ROOMS` | all | Optional comma-separated room allowlist. |
| `OPENSHARED_MAX_ROOMS` | `100` | Room creation limit. |
| `OPENSHARED_MAX_CONNECTIONS` | `500` | Concurrent WebSocket limit. |
| `OPENSHARED_MAX_NOTE_BYTES` | `262144` | Per-note body limit. |
| `OPENSHARED_MAX_MESSAGE_BYTES` | `32768` | Per-message limit. |
| `OPENSHARED_MESSAGE_RETENTION` | `1000` | Messages kept per room. |
| `OPENSHARED_MAX_PAYLOAD_BYTES` | `1048576` | WebSocket frame limit. |
| `OPENSHARED_OPS_PER_MINUTE` | `240` | Per-connection operation rate limit. |
| `OPENSHARED_HEARTBEAT_SECONDS` | `30` | WebSocket ping interval. |
| `OPENSHARED_AUTH_TIMEOUT_MS` | `5000` | Time allowed to send `hello`. |
| `OPENSHARED_LOG_LEVEL` | `info` | `debug`, `info`, `warn`, `error`. |
| `OPENSHARED_TUNNEL` | `off` | `opentunnel` enables the remote route. |
| `OPENSHARED_TUNNEL_ROUTE` | `openshared` | Lowercase DNS label for the tunnel URL. |
| `OPENSHARED_TUNNEL_API` | `https://opentunnel.xyz` | Self-hosted OpenTunnel API. |

`OPENSHARED_DATA_DIR` inside Docker is `/data`, and `XDG_DATA_HOME=/data` so the OpenTunnel identity is stored on the same volume.

## Reverse proxy (no OpenTunnel)

If you already run Caddy or Nginx, proxy `wss://shared.example.com/ws` to `http://127.0.0.1:8787/ws` and keep `/health` available for monitoring.

Caddy:

```caddyfile
shared.example.com {
  reverse_proxy 127.0.0.1:8787
}
```

Nginx:

```nginx
location / {
  proxy_pass http://127.0.0.1:8787;
  proxy_http_version 1.1;
  proxy_set_header Upgrade $http_upgrade;
  proxy_set_header Connection "upgrade";
  proxy_set_header Host $host;
  proxy_read_timeout 1h;
}
```

Then use `https://shared.example.com` (or `wss://shared.example.com/ws`) in the plugin config.

## Health endpoint

```json
{
  "ok": true,
  "name": "openshared-server",
  "version": "0.1.0",
  "uptime": 120,
  "rooms": 1,
  "connections": 2,
  "tunnel": {
    "enabled": true,
    "state": "ready",
    "url": "https://openshared.<id>.opentunnel.xyz",
    "route": "openshared"
  }
}
```

`/health` is unauthenticated but never contains notes, messages, tokens, or peer names.
