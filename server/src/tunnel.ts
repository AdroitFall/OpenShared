import { create } from "@opentunnel/client"
import type { TunnelConfig } from "./config.js"
import { logger } from "./log.js"

const log = logger("tunnel")

export type TunnelState = "off" | "connecting" | "ready" | "error" | "closed"

export interface TunnelStatus {
  enabled: boolean
  state: TunnelState
  url?: string
  route?: string
  error?: string
}

export interface TunnelManager {
  status(): TunnelStatus
  close(): Promise<void>
}

export function startTunnel(options: {
  config: TunnelConfig
  port: number
}): TunnelManager {
  if (!options.config.enabled) {
    return { status: () => ({ enabled: false, state: "off" }), close: async () => undefined }
  }

  let state: TunnelState = "connecting"
  let url: string | undefined
  let error: string | undefined
  let connection: { urls: Record<string, string>; close(): Promise<void> } | undefined
  let client: { dispose(): Promise<void> } | undefined
  let closed = false

  const clientOptions = options.config.api ? { api: options.config.api } : {}

  void (async () => {
    try {
      const clientInstance = create(clientOptions)
      client = clientInstance
      log.info(
        `connecting route "${options.config.route}" to 127.0.0.1:${options.port}` +
          (options.config.api ? ` through ${options.config.api}` : " through opentunnel.xyz"),
      )
      const connected = await clientInstance.tunnel.connect({
        routes: { [options.config.route]: `127.0.0.1:${options.port}` },
        onEvent(event: unknown) {
          const value = event as { type?: string }
          if (value?.type === "reconnecting") state = "connecting"
          if (value?.type === "connected") state = "ready"
          if (value?.type === "stopped" && !closed) state = "closed"
        },
      })
      connection = connected as unknown as { urls: Record<string, string>; close(): Promise<void> }
      url = connected.urls[options.config.route]
      if (!url) throw new Error("the OpenTunnel route did not return a public URL")
      state = "ready"
      log.info(`public URL: ${url}`)
      void connected.closed.then(() => {
        if (!closed) {
          state = "closed"
          log.warn("the OpenTunnel connection closed; the server is still available locally")
        }
      })
    } catch (caught) {
      state = "error"
      error = caught instanceof Error ? caught.message : String(caught)
      log.error("could not start the OpenTunnel route:", error)
    }
  })()

  return {
    status() {
      return {
        enabled: true,
        state,
        url,
        route: options.config.route,
        error,
      }
    },
    async close() {
      closed = true
      state = "closed"
      try {
        if (connection) await connection.close()
      } finally {
        if (client) await client.dispose()
      }
    },
  }
}
