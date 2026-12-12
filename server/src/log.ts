export type LogLevel = "debug" | "info" | "warn" | "error"

const ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 }

let current: LogLevel = "info"
const secrets = new Set<string>()

export function configureLogging(level: LogLevel): void {
  current = level
}

export function addSecret(value: string | undefined): void {
  if (value && value.length >= 8) secrets.add(value)
}

export function redact(value: string): string {
  let result = value
  for (const secret of secrets) result = result.split(secret).join("***")
  return result
}

function write(level: LogLevel, scope: string, args: unknown[]): void {
  if (ORDER[level] < ORDER[current]) return
  const message = args
    .map((arg) => {
      if (arg instanceof Error) return arg.stack ?? `${arg.name}: ${arg.message}`
      if (typeof arg === "string") return arg
      try {
        return JSON.stringify(arg)
      } catch {
        return String(arg)
      }
    })
    .join(" ")
  const line = `${new Date().toISOString()} ${level.toUpperCase()} [openshared-server:${scope}] ${redact(message)}`
  if (level === "error") console.error(line)
  else if (level === "warn") console.warn(line)
  else console.log(line)
}

export interface Logger {
  debug(...args: unknown[]): void
  info(...args: unknown[]): void
  warn(...args: unknown[]): void
  error(...args: unknown[]): void
}

export function logger(scope: string): Logger {
  return {
    debug: (...args) => write("debug", scope, args),
    info: (...args) => write("info", scope, args),
    warn: (...args) => write("warn", scope, args),
    error: (...args) => write("error", scope, args),
  }
}
