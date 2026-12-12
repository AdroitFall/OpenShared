import { describe, expect, it } from "bun:test"
import { isAuthorized } from "../src/auth.js"
import { resolveConfig } from "../src/config.js"

describe("auth", () => {
  it("accepts the configured token", () => {
    expect(isAuthorized("secret", "secret", false)).toBe(true)
  })

  it("rejects a different token", () => {
    expect(isAuthorized("other", "secret", false)).toBe(false)
    expect(isAuthorized("", "secret", false)).toBe(false)
  })

  it("only allows no token in insecure mode", () => {
    expect(isAuthorized("", undefined, false)).toBe(false)
    expect(isAuthorized("", undefined, true)).toBe(true)
  })
})

describe("server config", () => {
  it("requires a token unless insecure mode is enabled", () => {
    expect(() => resolveConfig({} as NodeJS.ProcessEnv)).toThrow()
    const config = resolveConfig({ OPENSHARED_ALLOW_INSECURE: "1" } as NodeJS.ProcessEnv)
    expect(config.allowInsecure).toBe(true)
    expect(config.port).toBe(8787)
  })

  it("parses tunnel settings and room allowlists", () => {
    const config = resolveConfig({
      OPENSHARED_TOKEN: "secret",
      OPENSHARED_TUNNEL: "opentunnel",
      OPENSHARED_TUNNEL_ROUTE: "shared",
      OPENSHARED_ROOMS: "default,team",
      OPENSHARED_PORT: "9000",
    } as NodeJS.ProcessEnv)
    expect(config.tunnel).toEqual({ enabled: true, route: "shared", api: undefined })
    expect(config.roomAllowlist).toEqual(["default", "team"])
    expect(config.port).toBe(9000)
  })

  it("rejects invalid tunnel route names", () => {
    expect(() =>
      resolveConfig({
        OPENSHARED_TOKEN: "secret",
        OPENSHARED_TUNNEL_ROUTE: "Bad_Route",
      } as NodeJS.ProcessEnv),
    ).toThrow()
  })
})
