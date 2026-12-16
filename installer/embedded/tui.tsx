import { createSignal } from "solid-js"
import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs"
import { homedir, hostname } from "node:os"
import { join } from "node:path"
import { Plugin, usePlugin } from "@opencode/plugin/tui"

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

function mergeSettings(...values: Settings[]): Settings {
  let result: Settings = {}
  for (const value of values) {
    result = {
      ...result,
      ...value,
      server: { ...(result.server ?? {}), ...(value.server ?? {}) },
    }
  }
  return result
}

function envSettings(): Settings {
  const url = process.env.OPENSHARED_SERVER_URL?.trim()
  const token = process.env.OPENSHARED_TOKEN?.trim() ?? process.env.OPENSHARED_SERVER_TOKEN?.trim()
  const space = process.env.OPENSHARED_SPACE?.trim()
  const name = process.env.OPENSHARED_NAME?.trim()
  const mode = process.env.OPENSHARED_MODE?.trim()
  return mergeSettings({
    ...(mode ? { mode } : {}),
    ...(space ? { space } : {}),
    ...(name ? { displayName: name } : {}),
    ...(url || token ? { server: { ...(url ? { url } : {}), ...(token ? { token } : {}) } } : {}),
  })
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

function copyText(context: { renderer: { copyToClipboardOSC52(text: string): boolean } }, text: string): boolean {
  try {
    if (context.renderer.copyToClipboardOSC52(text)) return true
  } catch {
    // Fall through to the platform clipboard.
  }
  try {
    if (process.platform === "win32") {
      execFileSync("clip.exe", [], { input: text })
      return true
    }
    if (process.platform === "darwin") {
      execFileSync("pbcopy", [], { input: text })
      return true
    }
  } catch {
    // No platform clipboard available.
  }
  return false
}

function validUrl(value: string): boolean {
  try {
    const parsed = new URL(value)
    return ["http:", "https:", "ws:", "wss:"].includes(parsed.protocol) && Boolean(parsed.host)
  } catch {
    return false
  }
}

function apiURL(server: string, path: string): URL {
  const url = new URL(server)
  if (url.protocol === "ws:") url.protocol = "http:"
  if (url.protocol === "wss:") url.protocol = "https:"
  url.pathname = path
  url.search = ""
  url.hash = ""
  return url
}

interface TunnelStatus {
  enabled: boolean
  state: "off" | "connecting" | "ready" | "error" | "closed"
  url?: string
  route?: string
  error?: string
}

async function tunnelRequest(settings: Settings, method: "GET" | "POST" | "DELETE"): Promise<TunnelStatus> {
  const server = settings.server?.url?.trim()
  const token = settings.server?.token?.trim()
  if (!server) throw new Error("Set the server URL first with OpenShared: Configure server.")
  if (!token) throw new Error("Set the server token first with OpenShared: Configure server.")
  const response = await fetch(apiURL(server, "/api/tunnel"), {
    method,
    headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
    body: method === "POST" ? "{}" : undefined,
  })
  const data = (await response.json().catch(() => ({}))) as {
    ok?: boolean
    error?: string
    tunnel?: TunnelStatus
  }
  if (!response.ok || data.ok === false) {
    throw new Error(data.error ?? `The server returned HTTP ${response.status}.`)
  }
  if (!data.tunnel) throw new Error("The server did not return a tunnel status.")
  return data.tunnel
}

function describeTunnel(status: TunnelStatus): string {
  if (!status.enabled) return "Remote access is off."
  if (status.state === "ready" && status.url) return `Remote access is ready:\n${status.url}`
  if (status.state === "error") return `Remote access failed: ${status.error ?? "unknown error"}`
  return `Remote access is ${status.state}${status.route ? ` (route ${status.route})` : ""}.`
}

function Sidebar() {
  const context = usePlugin()

  return (
    <box flexDirection="column">
      <box flexDirection="row" gap={1}>
        <text fg={context.theme.text.base}>{"OpenShared"}</text>
        <text fg={context.theme.text.base}>{"· /openshared"}</text>
      </box>
      <box flexDirection="row" gap={1} onMouseUp={() => context.keymap.dispatch("openshared.settings")}>
        <text fg={context.theme.text.base}>{"Configure server"}</text>
      </box>
      <box flexDirection="row" gap={1} onMouseUp={() => context.keymap.dispatch("openshared.tunnel")}>
        <text fg={context.theme.text.base}>{"OpenTunnel remote access"}</text>
      </box>
      <box flexDirection="row" gap={1} onMouseUp={() => context.keymap.dispatch("openshared.status")}>
        <text fg={context.theme.text.base}>{"Show status"}</text>
      </box>
    </box>
  )
}

export default Plugin.define({
  id: "openshared.tui",
  setup(context) {
    const file = join(configDir(), "openshared.json")

    const resolveSettings = (): Settings => {
      const global = readSettings(file)
      const directory = (context.location as { directory?: string } | undefined)?.directory
      const project = directory ? readSettings(join(directory, ".opencode", "openshared.json")) : {}
      const options = (context.options ?? {}) as Settings
      const merged = mergeSettings(global, project, options, envSettings())
      const fallbackUrl =
        typeof merged.serverUrl === "string"
          ? merged.serverUrl
          : typeof merged.url === "string"
            ? merged.url
            : undefined
      const fallbackToken = typeof merged.token === "string" ? merged.token : undefined
      return mergeSettings(merged, {
        server: {
          ...(merged.server ?? {}),
          ...(fallbackUrl && !merged.server?.url ? { url: fallbackUrl } : {}),
          ...(fallbackToken && !merged.server?.token ? { token: fallbackToken } : {}),
        },
      })
    }

    const configure = async (): Promise<Settings | undefined> => {
      const current = resolveSettings()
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
        return settings
      } catch (error) {
        context.ui.toast.show({
          title: "OpenShared",
          message: `Could not write ${file}: ${error instanceof Error ? error.message : String(error)}`,
          variant: "error",
        })
        return undefined
      }
    }

    const status = async (): Promise<void> => {
      const current = resolveSettings()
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

    const remote = async (): Promise<void> => {
      let current = resolveSettings()
      const action = await context.ui.dialog.select({
        title: "OpenTunnel remote access",
        options: [
          {
            title: "Enable remote access",
            value: "enable",
            description: "Start an OpenTunnel route and get a public URL for the relay.",
          },
          {
            title: "Disable remote access",
            value: "disable",
            description: "Close the public route. Local access keeps working.",
          },
          {
            title: "Show tunnel status",
            value: "status",
            description: "Check whether the relay is reachable through OpenTunnel.",
          },
        ],
      })
      if (!action) return
      if (action === "enable" && (!current.server?.url?.trim() || !current.server?.token?.trim())) {
        context.ui.toast.show({
          title: "OpenShared",
          message: "Set the relay URL and token first. OpenTunnel will continue after saving.",
          duration: 5000,
        })
        const saved = await configure()
        if (!saved) return
        current = saved
      }
      try {
        if (action === "disable") {
          const result = await tunnelRequest(current, "DELETE")
          context.ui.toast.show({
            title: "OpenShared",
            message: describeTunnel(result),
            variant: result.state === "error" ? "error" : "success",
            duration: 8000,
          })
          return
        }
        if (action === "status") {
          const result = await tunnelRequest(current, "GET")
          context.ui.toast.show({
            title: "OpenShared",
            message: describeTunnel(result),
            variant: result.state === "error" ? "error" : "info",
            duration: 10000,
          })
          return
        }

        context.ui.toast.show({
          title: "OpenShared",
          message: "Starting OpenTunnel… this can take a minute for the certificate.",
          duration: 5000,
        })
        let result = await tunnelRequest(current, "POST")
        const deadline = Date.now() + 120_000
        while (result.state === "connecting" && Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 2000))
          result = await tunnelRequest(current, "GET")
        }
        if (result.state === "error") {
          throw new Error(result.error ?? "OpenTunnel failed to start.")
        }
        if (result.state === "ready" && result.url) {
          const publicURL = result.url
          await new Promise<void>((resolve) => {
            let settled = false
            const finish = () => {
              if (settled) return
              settled = true
              resolve()
            }
            context.ui.dialog.show(
              () => {
                const [copied, setCopied] = createSignal(false)
                const close = () => {
                  context.ui.dialog.clear()
                  finish()
                }
                return (
                  <box flexDirection="column" gap={1} padding={1}>
                    <text fg={context.theme.text.base}>{"OpenTunnel is ready"}</text>
                    <box
                      flexDirection="row"
                      gap={1}
                      onMouseUp={() => {
                        const ok = copyText(context, publicURL)
                        setCopied(ok)
                        context.ui.toast.show({
                          title: "OpenShared",
                          message: ok ? "Public URL copied to the clipboard." : "Could not copy to the clipboard.",
                          variant: ok ? "success" : "error",
                          duration: 6000,
                        })
                      }}
                    >
                      <text fg={context.theme.text.base}>{publicURL}</text>
                    </box>
                    <text fg={context.theme.text.base}>
                      {copied() ? "Copied. Press Esc or click Close when done." : "Click the URL to copy it."}
                    </text>
                    <box flexDirection="row" gap={1} onMouseUp={close}>
                      <text fg={context.theme.text.base}>{"Close"}</text>
                    </box>
                  </box>
                )
              },
              finish,
            )
            context.ui.dialog.set({ size: "large", centered: true })
          })
        }
        context.ui.toast.show({
          title: "OpenShared",
          message: describeTunnel(result),
          variant: result.state === "ready" ? "success" : "warning",
          duration: 12000,
        })
      } catch (error) {
        context.ui.toast.show({
          title: "OpenShared",
          message: error instanceof Error ? error.message : String(error),
          variant: "error",
          duration: 12000,
        })
      }
    }

    context.ui.slot({
      append: "sidebar.content",
      render: () => <Sidebar />,
    })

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
          run: async () => {
            await configure()
          },
        },
        {
          id: "openshared.tunnel",
          title: "OpenShared: OpenTunnel remote access",
          group: "OpenShared",
          palette: true,
          suggested: true,
          run: remote,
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
