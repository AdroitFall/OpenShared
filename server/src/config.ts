import { resolve } from "node:path"
import type { LogLevel } from "./log.js"

export interface TunnelConfig {
  enabled: boolean
  route: string
  api?: string
}

export interface ServerConfig {
  host: string
  port: number
  dataDir: string
  token?: string
  allowInsecure: boolean
  maxRooms: number
  maxConnections: number
  maxNoteBytes: number
  maxMessageBytes: number
  messageRetention: number
  maxPayloadBytes: number
  heartbeatSeconds: number
  authTimeoutMs: number
  opsPerMinute: number
  roomAllowlist?: string[]
  logLevel: LogLevel
  tunnel: TunnelConfig
}

function text(value: string | undefined): string | undefined {
  const trimmed = value?.trim()
  return trimmed === "" ? undefined : trimmed
}

function number(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = value === undefined ? NaN : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

function boolean(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback
  return ["1", "true", "yes", "on"].includes(value.trim().toLowerCase())
}

export function resolveConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const token = text(env.OPENSHARED_TOKEN)
  const allowInsecure = boolean(env.OPENSHARED_ALLOW_INSECURE, false)
  const allowlist = text(env.OPENSHARED_ROOMS)
    ?.split(",")
    .map((entry) => entry.trim())
    .filter(Boolean)

  const tunnelValue = (text(env.OPENSHARED_TUNNEL) ?? "off").toLowerCase()
  const tunnelEnabled = ["opentunnel", "on", "true", "1", "yes"].includes(tunnelValue)
  const route = text(env.OPENSHARED_TUNNEL_ROUTE) ?? "openshared"

  if (allowlist && !allowlist.every((entry) => /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(entry))) {
    throw new Error("OPENSHARED_ROOMS contains an invalid room name.")
  }
  if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(route)) {
    throw new Error("OPENSHARED_TUNNEL_ROUTE must be a lowercase DNS label (a-z, 0-9, -).")
  }
  if (!token && !allowInsecure) {
    throw new Error(
      "OPENSHARED_TOKEN is required. Generate one with: openssl rand -hex 32 (or set OPENSHARED_ALLOW_INSECURE=1 for local development only).",
    )
  }

  const logLevel = (text(env.OPENSHARED_LOG_LEVEL) ?? "info") as LogLevel

  return {
    host: text(env.OPENSHARED_HOST) ?? "0.0.0.0",
    port: number(env.OPENSHARED_PORT, 8787, 1, 65535),
    dataDir: resolve(text(env.OPENSHARED_DATA_DIR) ?? "./data"),
    token,
    allowInsecure,
    maxRooms: number(env.OPENSHARED_MAX_ROOMS, 100, 1, 10000),
    maxConnections: number(env.OPENSHARED_MAX_CONNECTIONS, 500, 1, 100000),
    maxNoteBytes: number(env.OPENSHARED_MAX_NOTE_BYTES, 262144, 1024, 8 * 1024 * 1024),
    maxMessageBytes: number(env.OPENSHARED_MAX_MESSAGE_BYTES, 32768, 256, 1024 * 1024),
    messageRetention: number(env.OPENSHARED_MESSAGE_RETENTION, 1000, 10, 100000),
    maxPayloadBytes: number(env.OPENSHARED_MAX_PAYLOAD_BYTES, 1024 * 1024, 4096, 16 * 1024 * 1024),
    heartbeatSeconds: number(env.OPENSHARED_HEARTBEAT_SECONDS, 30, 5, 300),
    authTimeoutMs: number(env.OPENSHARED_AUTH_TIMEOUT_MS, 5000, 1000, 60000),
    opsPerMinute: number(env.OPENSHARED_OPS_PER_MINUTE, 240, 10, 100000),
    roomAllowlist: allowlist,
    logLevel: (["debug", "info", "warn", "error"] as const).includes(logLevel) ? logLevel : "info",
    tunnel: {
      enabled: tunnelEnabled,
      route,
      api: text(env.OPENSHARED_TUNNEL_API),
    },
  }
}
