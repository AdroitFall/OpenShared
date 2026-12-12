import { watch, type FSWatcher } from "node:fs"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin"
import { configDir, resolveConfig } from "./config.ts"
import { Engine } from "./engine.ts"
import { addSecret, configureLogging, logger } from "./log.ts"
import { Store } from "./store.ts"
import { registerTools } from "./tools/index.ts"

const log = logger("plugin")

/**
 * OpenShared.
 *
 * Server-only: every OpenCode instance opens an outbound WebSocket to one
 * OpenShared server. The plugin never listens and never changes existing notes,
 * instructions, sessions or tools. It adds the `openshared` tool namespace and
 * its own data directory under the OpenCode config directory.
 */
export default Plugin.define({
  id: "openshared",
  async setup(ctx) {
    const config = resolveConfig(ctx.options as Record<string, unknown>, ctx.location.directory)
    configureLogging(config.logLevel)
    addSecret(config.token)

    for (const warning of config.warnings) log.warn(warning)

    const store = new Store({
      dataDir: config.dataDir,
      peerName: config.displayName,
      retention: config.messageRetention,
      space: config.space,
    })
    await store.init()

    const engine = new Engine({ config, store })
    const tools = await registerTools(ctx, { ctx, config, store, engine })
    engine.start()

    const watchers: FSWatcher[] = []
    let reloadTimer: ReturnType<typeof setTimeout> | undefined
    const reload = async (): Promise<void> => {
      try {
        const next = resolveConfig(ctx.options as Record<string, unknown>, ctx.location.directory)
        configureLogging(next.logLevel)
        addSecret(next.token)
        for (const warning of next.warnings) log.warn(warning)
        await engine.reload(next)
        log.info(
          next.enabled
            ? `configuration reloaded for space "${next.space}" (${next.serverUrl})`
            : "configuration reloaded; networking is disabled",
        )
      } catch (error) {
        log.error("could not reload the OpenShared configuration:", error)
      }
    }
    const scheduleReload = (): void => {
      if (reloadTimer) clearTimeout(reloadTimer)
      reloadTimer = setTimeout(() => {
        reloadTimer = undefined
        void reload()
      }, 250)
    }
    for (const directory of [configDir(), join(ctx.location.directory, ".opencode")]) {
      try {
        watchers.push(
          watch(directory, (_event, filename) => {
            if (!filename || filename.toString() === "openshared.json") scheduleReload()
          }),
        )
      } catch {
        // The directory may not exist; the global config directory is watched separately.
      }
    }

    log.info(
      `loaded for space "${store.space}" as ${store.peer.name} (${config.enabled ? `server ${config.serverUrl}` : "networking disabled"})`,
    )

    return async () => {
      if (reloadTimer) clearTimeout(reloadTimer)
      for (const watcher of watchers) {
        try {
          watcher.close()
        } catch {
          // ignore
        }
      }
      engine.stop()
      await store.flush()
      await tools.dispose()
      log.info("unloaded")
    }
  },
})
