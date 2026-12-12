import { normalizeServerUrl } from "../config.ts"
import type { ToolSpec } from "./deps.ts"

export const spaceTool: ToolSpec = {
  name: "spaces",
  description:
    "List or switch OpenShared spaces (server rooms). A space is an isolated set of notes, todos and messages. Actions: list, status, use.",
  input: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "status", "use"] },
      space: { type: "string", description: "Space name for action=use." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  async run(input, _context, deps) {
    const action = String(input.action ?? "").toLowerCase()

    switch (action) {
      case "list": {
        const local = deps.store.space
        const rooms = await deps.engine.rooms()
        const lines = [`Current space: ${local}`]
        if (rooms.length === 0) {
          lines.push("Server rooms: unavailable while disconnected.")
        } else {
          lines.push("Server rooms:")
          for (const room of rooms) {
            lines.push(
              `- ${room.space}${room.space === local ? " (current)" : ""}: ${room.peers} peer(s), ${room.notes} note(s), ${room.todos} todo(s), ${room.messages} message(s)`,
            )
          }
        }
        return lines.join("\n")
      }

      case "status": {
        const status = deps.engine.status()
        return JSON.stringify(status, null, 2)
      }

      case "use": {
        const space = String(input.space ?? "").trim()
        if (!space) throw new Error("space is required for action=use.")
        await deps.engine.setSpace(space)
        return `Switched to space "${space}". The client reconnects to that room and loads its local cache.`
      }

      default:
        throw new Error(`Unknown action "${action}". Use list, status or use.`)
    }
  },
}

export const syncTool: ToolSpec = {
  name: "sync",
  description:
    "Connection and sync control for OpenShared. Actions: status, doctor, connect, disconnect, now, peers. The plugin only makes outbound connections; it never listens.",
  input: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["status", "doctor", "connect", "disconnect", "now", "peers"] },
      serverUrl: {
        type: "string",
        description: "For connect: server URL such as https://host or wss://host. Not persisted.",
      },
      token: { type: "string", description: "For connect: server token. Not persisted." },
      space: { type: "string", description: "For connect: space name." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  async run(input, _context, deps) {
    const action = String(input.action ?? "").toLowerCase()

    switch (action) {
      case "status": {
        return JSON.stringify(deps.engine.status(), null, 2)
      }

      case "peers": {
        const peers = deps.engine.peers()
        if (peers.length === 0) return "No other peers are connected to this space."
        return [
          `Peers in "${deps.store.space}":`,
          ...peers.map((peer) => `- ${peer.name} (${peer.id}) v${peer.version}`),
        ].join("\n")
      }

      case "connect": {
        const raw = typeof input.serverUrl === "string" ? input.serverUrl.trim() : ""
        if (!raw) throw new Error("serverUrl is required for action=connect.")
        const url = normalizeServerUrl(raw)
        const token = typeof input.token === "string" ? input.token.trim() : undefined
        const space = typeof input.space === "string" ? input.space.trim() : undefined
        deps.engine.connect({ url, token, space })
        return `Connecting to ${url}${space ? ` in space "${space}"` : ""}. Use action=status to inspect it.`
      }

      case "disconnect": {
        deps.engine.disconnect("disconnected by tool")
        return "Disconnected. Local notes remain available and queued changes stay pending."
      }

      case "now": {
        deps.engine.syncNow()
        return deps.engine.status().status === "connected"
          ? "Sync round-trip requested."
          : "Not connected; queued changes will sync on the next connection."
      }

      case "doctor": {
        const status = deps.engine.status() as Record<string, any>
        const config = status.config as Record<string, any>
        const checks = [
          `mode: ${config.mode}`,
          `enabled: ${config.enabled}`,
          `space: ${status.space}`,
          `server: ${status.serverUrl ?? "(missing)"}`,
          `connection: ${status.status}`,
          `queued operations: ${status.queued}`,
          `conflicts: ${status.conflicts}`,
          `data directory: ${config.dataDir}`,
        ]
        if (Array.isArray(config.warnings)) {
          for (const warning of config.warnings) checks.push(`warning: ${warning}`)
        }
        if (status.lastError) checks.push(`last error: ${status.lastError}`)
        return ["OpenShared doctor:", ...checks.map((line) => `- ${line}`)].join("\n")
      }

      default:
        throw new Error(`Unknown action "${action}". Use status, doctor, connect, disconnect, now or peers.`)
    }
  },
}
