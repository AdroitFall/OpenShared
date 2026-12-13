import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import { randomUUID } from "node:crypto"
import { WebSocket, WebSocketServer } from "ws"
import { isAuthorized } from "./auth.js"
import { resolveConfig } from "./config.js"
import { addSecret, configureLogging, logger } from "./log.js"
import { RoomStore } from "./persist.js"
import { PROTOCOL_VERSION, type ClientOp, type ClientWireMessage, type PeerInfo } from "./protocol.js"
import { Room, RoomError } from "./room.js"
import { startTunnel, type TunnelManager, type TunnelStatus } from "./tunnel.js"

const log = logger("server")
const SPACE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/
const VERSION = "0.1.5"

interface Connection {
  ws: WebSocket
  req: import("node:http").IncomingMessage
  authed: boolean
  peer?: PeerInfo
  room?: Room
  authTimer?: ReturnType<typeof setTimeout>
  alive: boolean
  ops: number
  windowStart: number
}

function main(): void {
  const config = resolveConfig()
  configureLogging(config.logLevel)
  addSecret(config.token)
  if (!config.token) {
    log.warn("OPENSHARED_ALLOW_INSECURE is on: the server accepts connections without a token.")
  }

  const rooms = new RoomStore({
    dataDir: config.dataDir,
    maxRooms: config.maxRooms,
    limits: {
      maxNoteBytes: config.maxNoteBytes,
      maxMessageBytes: config.maxMessageBytes,
      messageRetention: config.messageRetention,
    },
  })

  let tunnel: TunnelManager | undefined
  const connections = new Map<WebSocket, Connection>()
  const seenOps = new Map<string, Set<string>>()
  const startedAt = Date.now()
  let shuttingDown = false

  const tunnelStatus = (): TunnelStatus => tunnel?.status() ?? { enabled: false, state: "off" }

  const enableTunnel = async (api?: string): Promise<TunnelStatus> => {
    const current = tunnel?.status()
    if (current && current.enabled && current.state !== "closed" && current.state !== "error") {
      return current
    }
    if (tunnel) await tunnel.close()
    tunnel = startTunnel({
      config: {
        enabled: true,
        route: config.tunnel.route,
        api: api ?? config.tunnel.api,
      },
      port: config.port,
    })
    return tunnelStatus()
  }

  const disableTunnel = async (): Promise<TunnelStatus> => {
    if (tunnel) {
      await tunnel.close()
      tunnel = undefined
    }
    return tunnelStatus()
  }

  const handleTunnelApi = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    const header = req.headers.authorization
    const token =
      typeof header === "string" && header.toLowerCase().startsWith("bearer ")
        ? header.slice("bearer ".length).trim()
        : ""
    if (!isAuthorized(token, config.token, config.allowInsecure)) {
      sendJson(res, 401, { ok: false, error: "unauthorized" })
      return
    }
    try {
      if (req.method === "GET") {
        sendJson(res, 200, { ok: true, tunnel: tunnelStatus() })
        return
      }
      if (req.method === "DELETE") {
        sendJson(res, 200, { ok: true, tunnel: await disableTunnel() })
        return
      }
      if (req.method === "POST") {
        const body = await readJson(req)
        const api = typeof body.api === "string" ? body.api : undefined
        sendJson(res, 200, { ok: true, tunnel: await enableTunnel(api) })
        return
      }
      sendJson(res, 405, { ok: false, error: "method not allowed" })
    } catch (error) {
      log.error("tunnel API failed:", error)
      sendJson(res, 500, { ok: false, error: error instanceof Error ? error.message : String(error) })
    }
  }

  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
    if (url.pathname === "/api/tunnel") {
      void handleTunnelApi(req, res)
      return
    }
    if (url.pathname === "/health") {
      res.writeHead(200, {
        "content-type": "application/json; charset=utf-8",
        "cache-control": "no-store",
        "x-content-type-options": "nosniff",
      })
      res.end(
        JSON.stringify({
          ok: true,
          name: "openshared-server",
          version: VERSION,
          uptime: Math.floor((Date.now() - startedAt) / 1000),
          rooms: rooms.all().length,
          connections: connections.size,
          tunnel: tunnelStatus(),
        }),
      )
      return
    }
    if (url.pathname === "/" || url.pathname === "/index.html") {
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" })
      res.end(
        `<!doctype html><meta charset="utf-8"><title>OpenShared server</title>` +
          `<h1>OpenShared server</h1><p>v${VERSION}</p>` +
          `<p><a href="/health">/health</a></p>` +
          `<p>This is a WebSocket relay. Configure the OpenCode plugin with the server URL and token.</p>`,
      )
      return
    }
    res.writeHead(404, { "content-type": "text/plain; charset=utf-8" })
    res.end("not found\n")
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: config.maxPayloadBytes })
  server.on("upgrade", (req, socket, head) => {
    let url: URL
    try {
      url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`)
    } catch {
      socket.destroy()
      return
    }
    if (url.pathname !== "/ws") {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      wss.emit("connection", ws, req)
    })
  })

  wss.on("connection", (ws, req) => {
    if (connections.size >= config.maxConnections) {
      ws.close(1013, "server is at its connection limit")
      return
    }
    const conn: Connection = {
      ws,
      req,
      authed: false,
      alive: true,
      ops: 0,
      windowStart: Date.now(),
    }
    connections.set(ws, conn)

    conn.authTimer = setTimeout(() => {
      if (!conn.authed) ws.close(4001, "authentication timeout")
    }, config.authTimeoutMs)

    ws.on("message", (data) => {
      void handleFrame(conn, data.toString())
    })
    ws.on("pong", () => {
      conn.alive = true
    })
    ws.on("error", (error) => {
      log.warn("websocket error:", error instanceof Error ? error.message : error)
    })
    ws.on("close", () => {
      if (conn.authTimer) clearTimeout(conn.authTimer)
      connections.delete(ws)
      if (conn.room) {
        log.info(`${conn.peer?.name ?? "peer"} left ${conn.room.space}`)
        broadcastPresence(conn.room)
      }
    })

    log.debug(`connection from ${req.socket.remoteAddress ?? "unknown"}`)
  })

  async function handleFrame(conn: Connection, raw: string): Promise<void> {
    let value: unknown
    try {
      value = JSON.parse(raw)
    } catch {
      conn.ws.close(1003, "expected JSON")
      return
    }
    if (!value || typeof value !== "object") {
      conn.ws.close(1003, "expected an object")
      return
    }
    const message = value as ClientWireMessage & Record<string, unknown>

    if (!conn.authed) {
      if (message.t !== "hello") {
        conn.ws.close(4001, "hello is required")
        return
      }
      await handleHello(conn, message)
      return
    }

    if (!rateAllowed(conn)) {
      send(conn.ws, {
        t: "error",
        code: "rate_limited",
        message: "Too many operations. Slow down and retry.",
      })
      return
    }

    switch (message.t) {
      case "op":
        handleOp(conn, message as { t: "op"; opID?: string; op?: ClientOp })
        return
      case "ping":
        send(conn.ws, { t: "pong", at: typeof message.at === "number" ? message.at : Date.now() })
        return
      case "rooms":
        sendRooms(conn)
        return
      default:
        send(conn.ws, { t: "error", code: "unknown_message", message: "Unknown message type." })
    }
  }

  async function handleHello(
    conn: Connection,
    message: { protocol?: unknown; space?: unknown; peer?: unknown; token?: unknown },
  ): Promise<void> {
    if (message.protocol !== PROTOCOL_VERSION) {
      conn.ws.close(4003, `protocol ${PROTOCOL_VERSION} required`)
      return
    }
    const space = typeof message.space === "string" ? message.space : ""
    if (!SPACE_RE.test(space)) {
      conn.ws.close(4004, "invalid space name")
      return
    }
    if (config.roomAllowlist && !config.roomAllowlist.includes(space)) {
      conn.ws.close(4004, "space is not in OPENSHARED_ROOMS")
      return
    }

    const header = conn.req.headers.authorization
    const headerToken =
      typeof header === "string" && header.toLowerCase().startsWith("bearer ")
        ? header.slice("bearer ".length).trim()
        : undefined
    const token = typeof message.token === "string" ? message.token : headerToken
    if (!isAuthorized(token ?? "", config.token, config.allowInsecure)) {
      conn.ws.close(4001, "invalid token")
      return
    }

    const rawPeer = message.peer && typeof message.peer === "object" ? (message.peer as Record<string, unknown>) : {}
    const peer: PeerInfo = {
      id: typeof rawPeer.id === "string" && rawPeer.id ? rawPeer.id.slice(0, 128) : `peer_${randomUUID()}`,
      name:
        typeof rawPeer.name === "string" && rawPeer.name
          ? rawPeer.name.slice(0, 100)
          : "anonymous",
      version: typeof rawPeer.version === "string" ? rawPeer.version.slice(0, 32) : "unknown",
    }

    let room: Room
    try {
      room = rooms.getOrCreate(space)
    } catch (error) {
      conn.ws.close(4004, error instanceof Error ? error.message : "cannot create room")
      return
    }

    conn.authed = true
    conn.peer = peer
    conn.room = room
    if (conn.authTimer) clearTimeout(conn.authTimer)
    conn.authTimer = undefined

    const peers = roomPeers(room)
    send(conn.ws, {
      t: "welcome",
      protocol: PROTOCOL_VERSION,
      space: room.space,
      serverTime: new Date().toISOString(),
      peers,
      room: {
        notes: room.summary(peers.length).notes,
        todos: room.summary(peers.length).todos,
        messages: room.summary(peers.length).messages,
        seq: room.snapshot().seq,
      },
      retention: config.messageRetention,
    })
    send(conn.ws, { t: "snapshot", ...room.snapshot() })
    broadcastPresence(room)
    log.info(`${peer.name} joined ${room.space} (${peers.length} peer(s))`)
  }

  function handleOp(
    conn: Connection,
    message: { opID?: string; op?: ClientOp },
  ): void {
    if (!conn.room || !conn.peer) return
    const room = conn.room
    const opID = typeof message.opID === "string" ? message.opID : randomUUID()
    const op = message.op
    if (!op || typeof op !== "object" || typeof op.type !== "string") {
      sendError(conn, "invalid", "op is required.", opID)
      return
    }

    const seen = seenOps.get(room.space) ?? new Set<string>()
    seenOps.set(room.space, seen)
    if (op.type !== "message.send" && seen.has(opID)) {
      send(conn.ws, { t: "ack", opID })
      return
    }
    if (seen.size > 10_000) seen.clear()
    seen.add(opID)

    try {
      switch (op.type) {
        case "note.put": {
          const note = room.putNote(op.note, conn.peer, op.expectedRev)
          rooms.schedule(room)
          broadcast(room.space, { t: "delta", note })
          send(conn.ws, { t: "ack", opID, id: note.id })
          return
        }
        case "note.delete": {
          const note = room.deleteNote(op.id, conn.peer, op.expectedRev)
          rooms.schedule(room)
          broadcast(room.space, { t: "delta", note })
          send(conn.ws, { t: "ack", opID, id: note.id })
          return
        }
        case "todo.put": {
          const todo = room.putTodo(op.todo, conn.peer, op.expectedRev)
          rooms.schedule(room)
          broadcast(room.space, { t: "delta", todo })
          send(conn.ws, { t: "ack", opID, id: todo.id })
          return
        }
        case "todo.delete": {
          const todo = room.deleteTodo(op.id, conn.peer, op.expectedRev)
          rooms.schedule(room)
          broadcast(room.space, { t: "delta", todo })
          send(conn.ws, { t: "ack", opID, id: todo.id })
          return
        }
        case "message.send": {
          const { message: stored, created } = room.addMessage(op.message, conn.peer)
          if (created) {
            rooms.schedule(room)
            const delta = { t: "delta" as const, message: stored }
            if (stored.to) {
              const targets = connectionsInRoom(room.space).filter(
                (entry) =>
                  entry.authed &&
                  entry.peer &&
                  (entry.peer.id === stored.to || entry.peer.name.toLowerCase() === stored.to?.toLowerCase()),
              )
              for (const target of targets) send(target.ws, delta)
              if (!targets.includes(conn)) send(conn.ws, delta)
            } else {
              broadcast(room.space, delta)
            }
          }
          send(conn.ws, { t: "ack", opID, id: stored.id, seq: stored.seq })
          return
        }
        case "sync.req": {
          const since = typeof op.sinceSeq === "number" && Number.isFinite(op.sinceSeq) ? op.sinceSeq : 0
          send(conn.ws, { t: "sync", ...room.syncSince(since) })
          send(conn.ws, { t: "ack", opID })
          return
        }
        default:
          sendError(conn, "invalid", `Unknown op type "${(op as { type: string }).type}".`, opID)
      }
    } catch (error) {
      if (error instanceof RoomError) {
        sendError(conn, error.code, error.message, opID, {
          note: error.current && "body" in error.current ? error.current : undefined,
          todo: error.current && "text" in error.current ? error.current : undefined,
        })
        return
      }
      log.error("op failed:", error)
      sendError(conn, "internal", "The server could not apply this operation.", opID)
    }
  }

  function sendRooms(conn: Connection): void {
    const summaries = rooms
      .all()
      .filter((room) => !config.roomAllowlist || config.roomAllowlist.includes(room.space))
      .map((room) => room.summary(roomPeers(room).length))
    send(conn.ws, { t: "rooms", rooms: summaries })
  }

  function roomPeers(room: Room): PeerInfo[] {
    const peers = new Map<string, PeerInfo>()
    for (const conn of connectionsInRoom(room.space)) {
      if (conn.peer) peers.set(conn.peer.id, conn.peer)
    }
    return [...peers.values()]
  }

  function connectionsInRoom(space: string): Connection[] {
    return [...connections.values()].filter((conn) => conn.authed && conn.room?.space === space)
  }

  function broadcast(space: string, message: unknown): void {
    for (const conn of connectionsInRoom(space)) send(conn.ws, message)
  }

  function broadcastPresence(room: Room): void {
    const peers = roomPeers(room)
    broadcast(room.space, { t: "presence", peers })
  }

  function rateAllowed(conn: Connection): boolean {
    const now = Date.now()
    if (now - conn.windowStart >= 60_000) {
      conn.windowStart = now
      conn.ops = 0
    }
    conn.ops += 1
    return conn.ops <= config.opsPerMinute
  }

  function sendError(
    conn: Connection,
    code: string,
    message: string,
    opID?: string,
    extra?: { note?: unknown; todo?: unknown },
  ): void {
    send(conn.ws, { t: "error", code, message, opID, ...(extra ?? {}) })
  }

  function send(ws: WebSocket, message: unknown): void {
    if (ws.readyState !== WebSocket.OPEN) return
    try {
      ws.send(JSON.stringify(message))
    } catch (error) {
      log.warn("could not send frame:", error instanceof Error ? error.message : error)
    }
  }

  const heartbeat = setInterval(() => {
    for (const conn of connections.values()) {
      if (!conn.alive) {
        conn.ws.terminate()
        continue
      }
      conn.alive = false
      try {
        conn.ws.ping()
      } catch {
        // the close handler removes it
      }
    }
  }, config.heartbeatSeconds * 1000)
  heartbeat.unref()

  async function shutdown(signal: string): Promise<void> {
    if (shuttingDown) return
    shuttingDown = true
    log.info(`shutting down (${signal})`)
    clearInterval(heartbeat)
    for (const conn of connections.values()) {
      try {
        conn.ws.close(1001, "server shutting down")
      } catch {
        // ignore
      }
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
    await rooms.flush()
    await disableTunnel()
    log.info("stopped")
    process.exit(0)
  }

  process.on("SIGINT", () => void shutdown("SIGINT"))
  process.on("SIGTERM", () => void shutdown("SIGTERM"))

  void rooms
    .init()
    .then(() => {
      server.listen(config.port, config.host, () => {
        log.info(`listening on http://${config.host}:${config.port} (data: ${config.dataDir})`)
        tunnel = startTunnel({ config: config.tunnel, port: config.port })
      })
    })
    .catch((error) => {
      log.error("could not start the server:", error)
      process.exit(1)
    })
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk)
    size += buffer.length
    if (size > 64 * 1024) throw new Error("request body is too large")
    chunks.push(buffer)
  }
  if (size === 0) return {}
  const value = JSON.parse(Buffer.concat(chunks).toString("utf8"))
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {}
}

function sendJson(res: ServerResponse, status: number, value: unknown): void {
  if (res.headersSent) return
  res.writeHead(status, {
    "content-type": "application/json; charset=utf-8",
    "cache-control": "no-store",
    "x-content-type-options": "nosniff",
  })
  res.end(JSON.stringify(value))
}

main()
