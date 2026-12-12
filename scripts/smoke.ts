/**
 * End-to-end smoke test: start the built relay, connect two plugin engines,
 * share notes/todos, check conflict handling, restart the relay, and verify
 * that state survives and peers reconnect.
 *
 * Run:
 *   cd server && bun run build
 *   bun run scripts/smoke.ts
 */
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
import type { OpenSharedConfig } from "../plugin/src/config.ts"
import { Engine } from "../plugin/src/engine.ts"
import { Store } from "../plugin/src/store.ts"

const root = fileURLToPath(new URL("..", import.meta.url))
const port = 19000 + Math.floor(Math.random() * 2000)
const token = `smoke-${Math.random().toString(36).slice(2)}-token`
const dataDir = await mkdtemp(join(tmpdir(), "openshared-smoke-data-"))
const clientDirs: string[] = []
let server: ReturnType<typeof Bun.spawn>

function startServer(): ReturnType<typeof Bun.spawn> {
  return Bun.spawn({
    cmd: ["node", "server/dist/index.js"],
    cwd: root,
    env: {
      ...process.env,
      OPENSHARED_TOKEN: token,
      OPENSHARED_PORT: String(port),
      OPENSHARED_DATA_DIR: dataDir,
      OPENSHARED_LOG_LEVEL: "warn",
    },
    stdout: "pipe",
    stderr: "pipe",
  })
}

function waitFor(check: () => boolean, timeoutMs = 8000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  return new Promise((resolve, reject) => {
    const tick = (): void => {
      if (check()) return resolve()
      if (Date.now() > deadline) return reject(new Error("timed out"))
      setTimeout(tick, 40)
    }
    tick()
  })
}

async function waitForHealth(): Promise<void> {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/health`)
      if (response.ok) return
    } catch {
      // still starting
    }
    await new Promise((resolve) => setTimeout(resolve, 100))
  }
  throw new Error("server did not become healthy")
}

async function connect(name: string): Promise<{ engine: Engine; store: Store }> {
  const dir = await mkdtemp(join(tmpdir(), `openshared-smoke-${name}-`))
  clientDirs.push(dir)
  const config: OpenSharedConfig = {
    mode: "server",
    enabled: true,
    space: "smoke",
    displayName: name,
    serverUrl: `ws://127.0.0.1:${port}/ws`,
    token,
    syncSeconds: 60,
    messageRetention: 100,
    requestTimeoutMs: 3000,
    dataDir: dir,
    logLevel: "error",
    warnings: [],
  }
  const store = new Store({ dataDir: dir, peerName: name, retention: 100, space: "smoke" })
  await store.init()
  const engine = new Engine({ config, store })
  engine.start()
  await waitFor(() => engine.status().status === "connected")
  return { engine, store }
}

try {
  server = startServer()
  await waitForHealth()

  const a = await connect("alpha")
  const b = await connect("beta")

  a.engine.notePut({ id: "hello", title: "Smoke", body: "shared from alpha", tags: ["smoke"] })
  await waitFor(() => b.store.state().notes.hello?.body === "shared from alpha")

  b.engine.todoPut({ id: "task", text: "check sync", done: false })
  await waitFor(() => a.store.state().todos.task?.text === "check sync")

  const rooms = await a.engine.rooms()
  if (!rooms.some((room) => room.space === "smoke")) throw new Error("room was not listed")

  b.engine.notePut({ id: "hello", title: "Smoke", body: "from beta", tags: ["smoke"] }, 1)
  await waitFor(() => a.store.state().notes.hello?.body === "from beta")

  let conflicted = false
  try {
    a.engine.notePut({ id: "hello", title: "Smoke", body: "stale from alpha", tags: ["smoke"] }, 1)
  } catch (error) {
    conflicted = error instanceof Error && error.name === "ConflictError"
  }
  if (!conflicted) throw new Error("a stale expectedRev was not rejected")
  if (a.store.state().notes.hello?.body !== "from beta") {
    throw new Error("a rejected write changed the local note")
  }

  const message = b.engine.messageSend({ text: "hello alpha", to: "alpha", kind: "request" })
  await waitFor(() => a.store.state().messages.some((entry) => entry.id === message.id))
  const inbox = await a.engine.inbox(0, undefined)
  if (inbox.messages[0]?.text !== "hello alpha") throw new Error("directed message was not received")

  server.kill()
  await new Promise((resolve) => setTimeout(resolve, 500))
  server = startServer()
  await waitForHealth()
  await waitFor(
    () => a.engine.status().status === "connected" && b.engine.status().status === "connected",
    15000,
  )
  await waitFor(() => a.store.state().notes.hello?.body === "from beta" && a.store.state().todos.task?.text === "check sync")

  console.log("smoke ok: notes, todos, stale-write rejection, directed messages, persistence and reconnect")
  a.engine.stop()
  b.engine.stop()
  await a.store.flush()
  await b.store.flush()
} finally {
  try {
    server?.kill()
  } catch {
    // ignore
  }
  await new Promise((resolve) => setTimeout(resolve, 300))
  await rm(dataDir, { recursive: true, force: true })
  for (const dir of clientDirs) await rm(dir, { recursive: true, force: true })
}
