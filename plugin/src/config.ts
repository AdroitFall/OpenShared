import { existsSync, readFileSync } from "node:fs"
import { homedir, hostname } from "node:os"
import { isAbsolute, join, resolve } from "node:path"
import type { LogLevel } from "./log.ts"

export interface OpenSharedConfig {
  mode: "server" | "off"
  enabled: boolean
  space: string
  displayName: string
  serverUrl?: string
  token?: string
  syncSeconds: number
  messageRetention: number
  requestTimeoutMs: number
  dataDir: string
  logLevel: LogLevel
  warnings: string[]
}

const SPACE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

function text(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

function number(value: unknown, fallback: number, min: number, max: number): number {
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function readJson(file: string, warnings: string[]): Record<string, unknown> {
  if (!existsSync(file)) return {}
  try {
    return object(JSON.parse(readFileSync(file, "utf8")))
  } catch (error) {
    warnings.push(`Could not read ${file}: ${error instanceof Error ? error.message : String(error)}`)
    return {}
  }
}

export function configDir(): string {
  const explicit = text(process.env.OPENSHARED_CONFIG_DIR)
  if (explicit) return resolve(explicit)
  const xdg = text(process.env.XDG_CONFIG_HOME)
  if (xdg) return join(xdg, "opencode")
  if (process.platform === "win32") return join(homedir(), ".config", "opencode")
  return join(homedir(), ".config", "opencode")
}

export function normalizeServerUrl(input: string): string {
  let value = input.trim().replace(/\/+$/, "")
  if (value.startsWith("https://")) value = `wss://${value.slice("https://".length)}`
  else if (value.startsWith("http://")) value = `ws://${value.slice("http://".length)}`
  if (!/^wss?:\/\//i.test(value)) {
    throw new Error("server.url must start with https://, http://, wss:// or ws://")
  }
  const url = new URL(value)
  if (!url.pathname || url.pathname === "/") url.pathname = "/ws"
  if (!url.pathname.endsWith("/ws")) url.pathname = `${url.pathname.replace(/\/+$/, "")}/ws`
  return url.toString()
}

function resolveDataDir(value: unknown, base: string): string {
  const configured = text(value)
  if (!configured) return join(base, "openshared")
  const expanded = configured.startsWith("~")
    ? join(homedir(), configured.slice(1))
    : configured
  return isAbsolute(expanded) ? expanded : resolve(base, expanded)
}

function pick(source: Record<string, unknown>, key: string): unknown {
  return source[key]
}

export function resolveConfig(
  options: Record<string, unknown>,
  projectDirectory: string,
): OpenSharedConfig {
  const warnings: string[] = []
  const base = configDir()
  const globalFile = readJson(join(base, "openshared.json"), warnings)
  const projectFile = readJson(join(projectDirectory, ".opencode", "openshared.json"), warnings)

  const merged: Record<string, unknown> = { ...globalFile, ...projectFile, ...options }
  const globalServer = object(globalFile.server)
  const projectServer = object(projectFile.server)
  const optionServer = object(options.server)
  const server = { ...globalServer, ...projectServer, ...optionServer }
  if (merged.url === undefined && server.url !== undefined) merged.url = server.url
  if (merged.token === undefined && server.token !== undefined) merged.token = server.token

  const mode = text(process.env.OPENSHARED_MODE) ?? text(merged.mode) ?? "server"
  const space =
    text(process.env.OPENSHARED_SPACE) ??
    text(merged.space) ??
    text(merged.room) ??
    "default"
  const displayName =
    text(process.env.OPENSHARED_NAME) ??
    text(merged.displayName) ??
    text(merged.name) ??
    hostname()

  const rawUrl =
    text(process.env.OPENSHARED_SERVER_URL) ??
    text(optionServer.url) ??
    text(projectServer.url) ??
    text(globalServer.url) ??
    text(merged.url) ??
    text(server.url) ??
    text(merged.serverUrl)
  const token =
    text(process.env.OPENSHARED_TOKEN) ??
    text(process.env.OPENSHARED_SERVER_TOKEN) ??
    text(optionServer.token) ??
    text(projectServer.token) ??
    text(globalServer.token) ??
    text(merged.token) ??
    text(server.token)

  let serverUrl: string | undefined
  if (rawUrl) {
    try {
      serverUrl = normalizeServerUrl(rawUrl)
    } catch (error) {
      warnings.push(error instanceof Error ? error.message : String(error))
    }
  }

  if (!["server", "off"].includes(mode)) {
    warnings.push(`Unknown mode "${mode}", falling back to "server".`)
  }
  if (!SPACE_RE.test(space)) {
    warnings.push(`Invalid space "${space}"; use letters, digits, "_" or "-" (max 64 characters).`)
  }
  if (mode !== "off" && !serverUrl) {
    warnings.push(
      "server.url is not configured. Set it in ~/.config/opencode/openshared.json, plugin options, or OPENSHARED_SERVER_URL.",
    )
  }
  if (mode !== "off" && !token) {
    warnings.push(
      "server.token is not configured. Set it in openshared.json, plugin options, or OPENSHARED_TOKEN.",
    )
  }

  const logLevel = (text(process.env.OPENSHARED_LOG_LEVEL) ?? text(merged.logLevel) ?? "info") as LogLevel

  return {
    mode: mode === "off" ? "off" : "server",
    enabled: mode !== "off" && Boolean(serverUrl && token && SPACE_RE.test(space)),
    space,
    displayName,
    serverUrl,
    token,
    syncSeconds: number(
      process.env.OPENSHARED_SYNC_SECONDS ?? merged.syncSeconds,
      15,
      5,
      300,
    ),
    messageRetention: number(merged.messageRetention, 500, 20, 10000),
    requestTimeoutMs: number(merged.requestTimeoutMs, 8000, 1000, 60000),
    dataDir: resolveDataDir(process.env.OPENSHARED_DATA_DIR ?? merged.dataDir, base),
    logLevel: (["debug", "info", "warn", "error"] as const).includes(logLevel as LogLevel)
      ? logLevel
      : "info",
    warnings,
  }
}

export function publicConfig(config: OpenSharedConfig): Record<string, unknown> {
  return {
    mode: config.mode,
    enabled: config.enabled,
    space: config.space,
    displayName: config.displayName,
    serverUrl: config.serverUrl,
    syncSeconds: config.syncSeconds,
    messageRetention: config.messageRetention,
    dataDir: config.dataDir,
    logLevel: config.logLevel,
    warnings: config.warnings,
  }
}

export function isSpaceName(value: string): boolean {
  return SPACE_RE.test(value)
}

export { pick }
