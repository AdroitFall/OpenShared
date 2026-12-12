import { Plugin } from "@opencode/plugin"
import { resolveConfig } from "./config.ts"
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

    log.info(
      `loaded for space "${store.space}" as ${store.peer.name} (${config.enabled ? `server ${config.serverUrl}` : "networking disabled"})`,
    )

    return async () => {
      engine.stop()
      await store.flush()
      await tools.dispose()
      log.info("unloaded")
    }
  },
})
