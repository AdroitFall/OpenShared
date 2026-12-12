#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SPEC='github:AdroitFall/OpenShared#main::path:plugin'
CONFIG_DIR="${OPENSHARED_CONFIG_DIR:-}"
SERVER=""
TOKEN=""
SPACE="default"
NAME=""
FORCE=0
PATH_MODE=0
UNINSTALL=0
PURGE=0

usage() {
  cat <<'EOF'
OpenShared plugin installer

Usage: ./install.sh [options]

Options:
  --server <url>    Optional server URL (https://host or wss://host)
  --token <token>   Optional shared server token
  --space <name>    Space/room name (default: default)
  --name <name>     Display name for this OpenCode instance
  --path            Install from this checkout instead of the Git package
  --force           Overwrite an existing openshared.json
  --uninstall       Remove the plugin entry
  --purge           With --uninstall, also remove the local OpenShared data
  -h, --help        Show this help
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --server) SERVER="${2:-}"; shift 2 ;;
    --token) TOKEN="${2:-}"; shift 2 ;;
    --space) SPACE="${2:-}"; shift 2 ;;
    --name) NAME="${2:-}"; shift 2 ;;
    --path) PATH_MODE=1; shift ;;
    --force) FORCE=1; shift ;;
    --uninstall) UNINSTALL=1; shift ;;
    --purge) PURGE=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "Unknown option: $1" >&2; usage; exit 2 ;;
  esac
done

if ! command -v opencode >/dev/null 2>&1; then
  echo "opencode is not on PATH. Install OpenCode first: https://opencode.ai/docs/" >&2
  exit 1
fi

if [[ -z "$CONFIG_DIR" ]]; then
  CONFIG_DIR="$(opencode debug paths config 2>/dev/null | head -n 1 | tr -d '\r' || true)"
fi
if [[ -z "$CONFIG_DIR" ]]; then
  CONFIG_DIR="${XDG_CONFIG_HOME:-$HOME/.config}/opencode"
fi
case "$CONFIG_DIR" in
  [A-Za-z]:\\*)
    if command -v wslpath >/dev/null 2>&1; then
      CONFIG_DIR="$(wslpath -u "$CONFIG_DIR")"
    elif command -v cygpath >/dev/null 2>&1; then
      CONFIG_DIR="$(cygpath -u "$CONFIG_DIR")"
    fi
    ;;
esac
mkdir -p "$CONFIG_DIR"

if [[ "$UNINSTALL" == "1" ]]; then
  opencode plugin remove "$SPEC" >/dev/null 2>&1 || true
  if [[ "$PURGE" == "1" ]]; then
    rm -rf "$CONFIG_DIR/openshared" "$CONFIG_DIR/plugins/opencode-openshared"
    echo "Removed plugin entry and local OpenShared data."
  else
    echo "Removed plugin entry. Local data in $CONFIG_DIR/openshared was kept (use --purge to remove it)."
  fi
  exit 0
fi

if [[ "$PATH_MODE" == "1" ]]; then
  DEST="$CONFIG_DIR/plugins/opencode-openshared"
  rm -rf "$DEST"
  mkdir -p "$DEST"
  cp -R "$ROOT/plugin/." "$DEST/"
  if command -v bun >/dev/null 2>&1; then
    (cd "$DEST" && bun install --production)
  elif command -v npm >/dev/null 2>&1; then
    (cd "$DEST" && npm install --omit=dev)
  else
    echo "Neither bun nor npm was found; the copied plugin cannot install @opencode/plugin." >&2
  fi
  echo "Installed the local plugin into $DEST (auto-discovered)."
else
  opencode plugin add "$SPEC"
fi

CONFIG_FILE="$CONFIG_DIR/openshared.json"
if [[ -f "$CONFIG_FILE" && "$FORCE" != "1" ]]; then
  echo "Keeping the existing $CONFIG_FILE (use --force to replace it)."
else
  escape() { printf '%s' "$1" | sed 's/\\/\\\\/g; s/"/\\"/g'; }
  cat > "$CONFIG_FILE" <<EOF
{
  "mode": "server",
  "space": "$(escape "$SPACE")",
  "displayName": "$(escape "${NAME:-$(hostname)}")",
  "server": {
    "url": "$(escape "$SERVER")",
    "token": "$(escape "$TOKEN")"
  },
  "syncSeconds": 15,
  "messageRetention": 500,
  "logLevel": "info"
}
EOF
  chmod 600 "$CONFIG_FILE" 2>/dev/null || true
  echo "Wrote $CONFIG_FILE"
fi

if [[ -z "$SERVER" || -z "$TOKEN" ]]; then
  echo
  echo "Restart OpenCode once, then run /openshared to set the server URL and token."
  echo "You can change them at any time with /openshared or the command palette."
else
  echo
  echo "Restart OpenCode or run /reload; you can change the server later with /openshared."
fi
