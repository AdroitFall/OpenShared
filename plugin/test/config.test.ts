import { describe, expect, it } from "bun:test"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { normalizeServerUrl, resolveConfig } from "../src/config.ts"

const previousConfigDir = process.env.OPENSHARED_CONFIG_DIR
process.env.OPENSHARED_CONFIG_DIR = join(tmpdir(), "openshared-no-config")

describe("config", () => {
  it("normalizes https and http URLs to websocket paths", () => {
    expect(normalizeServerUrl("https://example.com")).toBe("wss://example.com/ws")
    expect(normalizeServerUrl("http://127.0.0.1:8787/")).toBe("ws://127.0.0.1:8787/ws")
    expect(normalizeServerUrl("ws://host:1/custom")).toBe("ws://host:1/custom/ws")
  })

  it("rejects invalid URLs", () => {
    expect(() => normalizeServerUrl("example.com")).toThrow()
  })

  it("resolves file and environment values", () => {
    const previous = process.env.OPENSHARED_TOKEN
    process.env.OPENSHARED_TOKEN = "env-token"
    try {
      const config = resolveConfig(
        {
          mode: "server",
          space: "team",
          server: { url: "https://shared.example.com" },
        },
        process.cwd(),
      )
      expect(config.enabled).toBe(true)
      expect(config.token).toBe("env-token")
      expect(config.serverUrl).toBe("wss://shared.example.com/ws")
      expect(config.space).toBe("team")
    } finally {
      if (previous === undefined) delete process.env.OPENSHARED_TOKEN
      else process.env.OPENSHARED_TOKEN = previous
    }
  })

  it("disables networking when the token is missing", () => {
    const previous = process.env.OPENSHARED_TOKEN
    delete process.env.OPENSHARED_TOKEN
    try {
      const config = resolveConfig({ mode: "server", server: { url: "https://x" }, dataDir: process.cwd() }, process.cwd())
      expect(config.enabled).toBe(false)
      expect(config.warnings.some((warning) => warning.includes("token"))).toBe(true)
    } finally {
      if (previous !== undefined) process.env.OPENSHARED_TOKEN = previous
    }
  })
})

process.on("beforeExit", () => {
  if (previousConfigDir === undefined) delete process.env.OPENSHARED_CONFIG_DIR
  else process.env.OPENSHARED_CONFIG_DIR = previousConfigDir
})
