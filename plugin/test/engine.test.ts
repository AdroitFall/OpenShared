import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { WebSocketServer, type WebSocket } from "ws"
import type { OpenSharedConfig } from "../src/config.ts"
import { Engine } from "../src/engine.ts"
import { Store } from "../src/store.ts"

const dirs: string[] = []
const servers: WebSocketServer[] = []

async function waitFor(check: () => boolean, timeoutMs = 4000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error("condition was not met in time")
}

afterEach(async () => {
  for (const server of servers.splice(0)) await new Promise<void>((resolve) => server.close(() => resolve()))
  for (const dir of dirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe("engine", () => {
  it("connects, sends notes and receives messages", async () => {
    const port = await new Promise<number>((resolve) => {
      const wss = new WebSocketServer({ port: 0 }, () => {
        const address = wss.address()
        resolve(typeof address === "object" && address ? address.port : 0)
      })
      servers.push(wss)
      wss.on("connection", (socket: WebSocket) => {
        let seq = 0
        socket.on("message", (raw) => {
          const message = JSON.parse(raw.toString()) as Record<string, any>
          if (message.t === "hello") {
            socket.send(
              JSON.stringify({
                t: "welcome",
                protocol: 1,
                space: "default",
                serverTime: new Date().toISOString(),
                peers: [],
                room: { notes: 0, todos: 0, messages: 0, seq: 0 },
                retention: 50,
              }),
            )
            socket.send(JSON.stringify({ t: "snapshot", notes: [], todos: [], messages: [], seq: 0 }))
            return
          }
          if (message.t !== "op") return
          const op = message.op as Record<string, any>
          if (op.type === "note.put") {
            const note = {
              id: op.note.id,
              title: op.note.title,
              body: op.note.body,
              tags: op.note.tags,
              author: { id: "server", name: "server", version: "0.1.0" },
              createdAt: new Date().toISOString(),
              updatedAt: new Date().toISOString(),
              rev: 1,
            }
            socket.send(JSON.stringify({ t: "delta", note }))
            socket.send(JSON.stringify({ t: "ack", opID: message.opID, id: note.id }))
          }
          if (op.type === "message.send") {
            seq += 1
            const outbound = {
              id: op.message.id,
              seq,
              from: { id: "other", name: "other", version: "0.1.0" },
              kind: "chat",
              text: op.message.text,
              sentAt: new Date().toISOString(),
            }
            socket.send(JSON.stringify({ t: "delta", message: outbound }))
            socket.send(JSON.stringify({ t: "ack", opID: message.opID, id: outbound.id, seq }))
          }
        })
      })
    })

    const dir = await mkdtemp(join(tmpdir(), "openshared-engine-"))
    dirs.push(dir)
    const config: OpenSharedConfig = {
      mode: "server",
      enabled: true,
      space: "default",
      displayName: "tester",
      serverUrl: `ws://127.0.0.1:${port}/ws`,
      token: "token-1234567890",
      syncSeconds: 60,
      messageRetention: 50,
      requestTimeoutMs: 2000,
      dataDir: dir,
      logLevel: "error",
      warnings: [],
    }
    const store = new Store({ dataDir: dir, peerName: "tester", retention: 50, space: "default" })
    await store.init()
    const engine = new Engine({ config, store })
    engine.start()
    await waitFor(() => engine.status().status === "connected")

    const note = engine.notePut({ id: "n1", title: "Hello", body: "shared", tags: ["test"] })
    expect(note.rev).toBe(1)
    await waitFor(() => store.state().notes.n1?.body === "shared")

    engine.messageSend({ text: "hi", kind: "chat" })
    await waitFor(() => store.state().messages.some((message) => message.seq > 0))
    const inbox = await engine.inbox(0, undefined)
    expect(inbox.messages[0].text).toBe("hi")

    engine.stop()
    await store.flush()
  })
})
