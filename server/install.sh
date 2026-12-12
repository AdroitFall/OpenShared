#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

REMOTE=0
OPENTUNNEL_API=""
HOST_PORT=""
TOKEN=""
NO_BUILD=0
UPDATE=0
UNINSTALL=0
PURGE=0
LOGS=0

usage() {
  cat <<'EOF'
OpenShared server installer

Usage: ./install.sh [options]

Options:
  --remote                 Expose the relay through OpenTunnel (the system used by `opencode pair --remote`)
  --opentunnel-api <url>   Use a self-hosted OpenTunnel server
  --host-port <port>       Host port to publish (default: 8787, bound to 127.0.0.1)
  --token <token>          Set the shared token instead of generating one
  --no-build               Start without rebuilding the image
  --update                 Rebuild/pull and restart
  --uninstall              Stop and remove the container (keeps the data volume)
  --purge                  With --uninstall, also delete the data volume
  --logs                   Follow the server logs
  -h, --help               Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --remote) REMOTE=1; shift ;;
    --opentunnel-api) OPENTUNNEL_API="${2:-}"; shift 2 ;;
    --host-port) HOST_PORT="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    --no-build) NO_BUILD=1; shift ;;
    --update) UPDATE=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --purge) PURGE=1; shift ;;
    --logs) LOGS=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

if ! command -v docker >/dev/null 2>&1; then
  echo "Docker is required. Install Docker Desktop or Docker Engine first." >&2
  exit 1
fi
if docker compose version >/dev/null 2>&1; then
  COMPOSE=(docker compose)
elif command -v docker-compose >/dev/null 2>&1; then
  COMPOSE=(docker-compose)
else
  echo "Docker Compose v2 is required (docker compose)." >&2
  exit 1
fi

touch .env
if ! grep -q '^OPENSHARED_TOKEN=' .env 2>/dev/null; then
  echo "OPENSHARED_TOKEN=" >> .env
fi
if ! grep -q '^OPENSHARED_HOST_PORT=' .env 2>/dev/null; then
  echo "OPENSHARED_HOST_PORT=8787" >> .env
fi
if ! grep -q '^OPENSHARED_TUNNEL=' .env 2>/dev/null; then
  echo "OPENSHARED_TUNNEL=off" >> .env
fi

set_env() {
  local key="$1" value="$2"
  if grep -q "^${key}=" .env; then
    sed -i.bak "s|^${key}=.*|${key}=${value}|" .env
    rm -f .env.bak
  else
    echo "${key}=${value}" >> .env
  fi
}

get_env() {
  grep -E "^${1}=" .env 2>/dev/null | tail -n 1 | cut -d= -f2- || true
}

if [[ -z "$TOKEN" ]]; then
  TOKEN="$(get_env OPENSHARED_TOKEN)"
fi
if [[ -z "$TOKEN" || "$TOKEN" == "replace-with-a-long-random-token" ]]; then
  if command -v openssl >/dev/null 2>&1; then
    TOKEN="$(openssl rand -hex 32)"
  else
    TOKEN="$(head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n')"
  fi
  set_env OPENSHARED_TOKEN "$TOKEN"
fi

[[ -n "$HOST_PORT" ]] && set_env OPENSHARED_HOST_PORT "$HOST_PORT"
if [[ "$REMOTE" == "1" ]]; then
  set_env OPENSHARED_TUNNEL opentunnel
  [[ -n "$OPENTUNNEL_API" ]] && set_env OPENSHARED_TUNNEL_API "$OPENTUNNEL_API"
else
  [[ -n "$OPENTUNNEL_API" ]] && set_env OPENSHARED_TUNNEL_API "$OPENTUNNEL_API"
fi

if [[ "$UNINSTALL" == "1" ]]; then
  if [[ "$PURGE" == "1" ]]; then
    "${COMPOSE[@]}" down -v
  else
    "${COMPOSE[@]}" down
  fi
  echo "Stopped OpenShared. Data volume was $([[ "$PURGE" == "1" ]] && echo removed || echo kept)."
  exit 0
fi

if [[ "$LOGS" == "1" ]]; then
  "${COMPOSE[@]}" logs -f --tail=200
  exit 0
fi

if [[ "$UPDATE" == "1" ]]; then
  "${COMPOSE[@]}" build --pull
  "${COMPOSE[@]}" up -d
elif [[ "$NO_BUILD" == "1" ]]; then
  "${COMPOSE[@]}" up -d
else
  "${COMPOSE[@]}" up -d --build
fi

PORT="$(get_env OPENSHARED_HOST_PORT)"; PORT="${PORT:-8787}"
URL="http://127.0.0.1:${PORT}/health"
echo "Waiting for ${URL} ..."
READY=0
for ((i = 0; i < 120; i++)); do
  if command -v curl >/dev/null 2>&1; then
    BODY="$(curl -fsS "$URL" 2>/dev/null || true)"
  else
    BODY="$(wget -qO- "$URL" 2>/dev/null || true)"
  fi
  if [[ -n "$BODY" ]]; then READY=1; break; fi
  sleep 1
done
if [[ "$READY" != "1" ]]; then
  echo "The server did not become healthy. Run: ${COMPOSE[*]} logs --tail=200" >&2
  exit 1
fi

TUNNEL_URL=""
if [[ "$(get_env OPENSHARED_TUNNEL)" == "opentunnel" ]]; then
  echo "Waiting for the OpenTunnel certificate and route (up to 3 minutes) ..."
  for ((i = 0; i < 180; i++)); do
    if command -v curl >/dev/null 2>&1; then
      BODY="$(curl -fsS "$URL" 2>/dev/null || true)"
    else
      BODY="$(wget -qO- "$URL" 2>/dev/null || true)"
    fi
    TUNNEL_URL="$(printf '%s' "$BODY" | sed -n 's/.*"url":"\([^"]*\)".*/\1/p')"
    [[ -n "$TUNNEL_URL" ]] && break
    sleep 1
  done
  if [[ -z "$TUNNEL_URL" ]]; then
    echo "The OpenTunnel route is not ready yet. Check: ${COMPOSE[*]} logs --tail=200" >&2
    echo "The relay is still available locally at ${URL%/health}." >&2
    exit 1
  fi
fi

PLUGIN_URL="${TUNNEL_URL:-http://127.0.0.1:${PORT}}"
cat <<EOF

OpenShared server is running.
  local health:  ${URL}
  server URL:    ${PLUGIN_URL}
  token:         ${TOKEN}

Plugin configuration (${HOME}/.config/opencode/openshared.json):
{
  "mode": "server",
  "space": "default",
  "displayName": "$(hostname)",
  "server": {
    "url": "${PLUGIN_URL}",
    "token": "${TOKEN}"
  }
}

Or run the plugin installer:
  ./install.sh --server "${PLUGIN_URL}" --token "${TOKEN}"

Logs: ${COMPOSE[*]} logs -f
EOF
