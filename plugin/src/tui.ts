import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin/tui"

interface Settings {
  mode?: string
  space?: string
  displayName?: string
  server?: { url?: string; token?: string; [key: string]: unknown }
  syncSeconds?: number
  messageRetention?: number
  logLevel?: string
  [key: string]: unknown
}

function configDir(): string {
  const explicit = process.env.OPENSHARED_CONFIG_DIR?.trim()
  if (explicit) return explicit
  const xdg = process.env.XDG_CONFIG_HOME?.trim()
  if (xdg) return join(xdg, "opencode")
  return join(homedir(), ".config", "opencode")
}

function readSettings(file: string): Settings {
  if (!existsSync(file)) return {}
  try {
    const value = JSON.parse(readFileSync(file, "utf8"))
    return value && typeof value === "object" ? (value as Settings) : {}
  } catch {
    return {}
  }
}

function writeSettings(file: string, value: Settings): void {
  mkdirSync(join(file, ".."), { recursive: true })
  const tmp = `${file}.${process.pid}.${Date.now()}.tmp`
  writeFileSync(tmp, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
  try {
    renameSync(tmp, file)
  } catch {
    writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
    try {
      // Best effort cleanup; the direct write already succeeded.
      rmSync(tmp, { force: true })
    } catch {
      // ignore
    }
  }
}

function validUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return ["http:", "https:", "ws:", "wss:"].includes(parsed.protocol) && Boolean(parsed.host)
  } catch {
    return false
  }
}

export default Plugin.define({
  id: "openshared.tui",
  setup(context) {
    const file = join(configDir(), "openshared.json")

    const configure = async (): Promise<void> => {
      const current = readSettings(file)
      const currentUrl = typeof current.server?.url === "string" ? current.server.url : ""
      const currentToken = typeof current.server?.token === "string" ? current.server.token : ""
      const currentSpace = typeof current.space === "string" ? current.space : "default"
      const currentName =
        typeof current.displayName === "string" && current.displayName
          ? current.displayName
          : hostname()

      const url = await context.ui.dialog.prompt({
        title: "OpenShared server URL",
        placeholder: currentUrl || "http://127.0.0.1:8787",
      })
      if (url === undefined) return
      const nextUrl = url.trim() || currentUrl
      if (!nextUrl || !validUrl(nextUrl)) {
        context.ui.toast.show({
          title: "OpenShared",
          message: nextUrl ? "That does not look like an http(s) or ws(s) URL." : "A server URL is required.",
          variant: "error",
        })
        return
      }

      const token = await context.ui.dialog.prompt({
        title: "OpenShared token",
        placeholder: currentToken ? "Leave blank to keep the current token" : "shared server token",
      })
      if (token === undefined) return
      const nextToken = token.trim() || currentToken
      if (!nextToken) {
        context.ui.toast.show({
          title: "OpenShared",
          message: "A server token is required. Run the command again when you have it.",
          variant: "error",
        })
        return
      }

      const space = await context.ui.dialog.prompt({
        title: "OpenShared space",
        placeholder: currentSpace,
      })
      if (space === undefined) return

      const name = await context.ui.dialog.prompt({
        title: "Display name",
        placeholder: currentName,
      })
      if (name === undefined) return

      const settings: Settings = {
        ...current,
        mode: "server",
        space: space.trim() || currentSpace,
        displayName: name.trim() || currentName,
        server: { ...(current.server ?? {}), url: nextUrl, token: nextToken },
        syncSeconds: current.syncSeconds ?? 15,
        messageRetention: current.messageRetention ?? 500,
        logLevel: current.logLevel ?? "info",
      }
      try {
        writeSettings(file, settings)
        context.ui.toast.show({
          title: "OpenShared",
          message: `Saved ${file}. The plugin will reconnect automatically.`,
          variant: "success",
        })
      } catch (error) {
        context.ui.toast.show({
          title: "OpenShared",
          message: `Could not write ${file}: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
      }
    }

    const status = async (): Promise<void> => {
      const current = readSettings(file)
      const url = typeof current.server?.url === "string" ? current.server.url : ""
      const space = typeof current.space === "string" ? current.space : "default"
      context.ui.toast.show({
        title: "OpenShared",
        message: url
          ? `space ${space} · ${url}\nUse "OpenShared: Configure server" to change it.`
          : `Not configured yet.\nUse "OpenShared: Configure server" to set the URL and token.`,
        duration: 8000,
      })
    }

    context.keymap.layer(() => ({
      mode: "global",
      priority: 10,
      commands: [
        {
          id: "openshared.settings",
          title: "OpenShared: Configure server",
          group: "OpenShared",
          palette: true,
          slash: { name: "openshared" },
          suggested: true,
          run: configure,
        },
        {
          id: "openshared.status",
          title: "OpenShared: Show status",
          group: "OpenShared",
          palette: true,
          run: status,
        },
      ],
    }))
  },
})
