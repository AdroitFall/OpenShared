import { randomUUID } from "node:crypto"
import type { OpenSharedConfig } from "./config.ts"
import { logger } from "./log.ts"
import type {
  ClientOp,
  Message,
  MessageKind,
  Note,
  NoteInput,
  PeerInfo,
  RoomSummary,
  ServerWireMessage,
  Todo,
  TodoInput,
} from "./protocol.ts"
import { PROTOCOL_VERSION, isServerMessage } from "./protocol.ts"
import { Store } from "./store.ts"

export type EngineStatus =
  | "disabled"
  | "connecting"
  | "connected"
  | "reconnecting"
  | "disconnected"
  | "error"

interface EngineOptions {
  config: OpenSharedConfig
  store: Store
}

const log = logger("engine")
const AUTH_FAILURE_CODES = new Set([4001, 4003, 4004])

export class Engine {
  private config: OpenSharedConfig
  private readonly store: Store
  private socket?: WebSocket
  private stopped = true
  private connecting = false
  private awaitingSnapshot = false
  private statusValue: EngineStatus = "disabled"
  private attempts = 0
  private reconnectTimer?: ReturnType<typeof setTimeout>
  private pingTimer?: ReturnType<typeof setInterval>
  private syncTimer?: ReturnType<typeof setInterval>
  private peersValue: PeerInfo[] = []
  private lastErrorValue?: string
  private lastSyncAtValue?: string
  private connectedAtValue?: string
  private readonly listeners = new Set<() => void>()
  private roomsWaiter?: {
    resolve: (rooms: RoomSummary[]) => void
    timer: ReturnType<typeof setTimeout>
  }
  private url?: string
  private token?: string

  constructor(options: EngineOptions) {
    this.config = options.config
    this.store = options.store
    this.url = options.config.serverUrl
    this.token = options.config.token
  }

  get space(): string {
    return this.store.space
  }

  get peer(): PeerInfo {
    return this.store.peer
  }

  start(): void {
    this.stopped = false
    if (!this.config.enabled) {
      this.statusValue = "disabled"
      return
    }
    this.connect()
  }

  stop(): void {
    this.stopped = true
    this.clearTimers()
    this.attempts = 0
    this.awaitingSnapshot = false
    this.statusValue = "disabled"
    const socket = this.socket
    this.socket = undefined
    if (socket) {
      try {
        socket.close(1000, "plugin unloaded")
      } catch {
        // ignore a socket that is already closed
      }
    }
    this.roomsWaiter?.resolve([])
    this.roomsWaiter = undefined
    this.emit()
  }

  disconnect(reason = "disconnected by tool"): void {
    this.stopped = true
    this.clearTimers()
    this.attempts = 0
    this.statusValue = "disconnected"
    this.lastErrorValue = reason
    const socket = this.socket
    this.socket = undefined
    if (socket) {
      try {
        socket.close(1000, "disconnected")
      } catch {
        // ignore
      }
    }
    this.emit()
  }

  connect(options?: { url?: string; token?: string; space?: string }): void {
    if (options?.url) this.url = options.url
    if (options?.token) this.token = options.token
    if (options?.space) {
      void this.store.setSpace(options.space).then(() => {
        this.stopped = false
        this.attempts = 0
        this.connectNow()
      })
      return
    }
    this.stopped = false
    this.attempts = 0
    this.closeSocket("reconnecting")
    this.connectNow()
  }

  async setSpace(space: string): Promise<void> {
    await this.store.setSpace(space)
    if (this.stopped) return
    this.closeSocket("switching space")
    this.connectNow()
  }

  async reload(next: OpenSharedConfig): Promise<void> {
    const previousSpace = this.store.space
    this.config = next
    this.url = next.serverUrl
    this.token = next.token
    this.store.peerName = next.displayName
    if (next.space !== previousSpace) {
      try {
        await this.store.setSpace(next.space)
      } catch (error) {
        log.warn("could not switch space from updated config:", error)
      }
    }
    this.closeSocket("configuration changed")
    this.clearTimers()
    this.attempts = 0
    this.awaitingSnapshot = false
    this.peersValue = []
    this.connectedAtValue = undefined
    if (!next.enabled) {
      this.stopped = true
      this.statusValue = "disabled"
      this.lastErrorValue = next.warnings[0] ?? "OpenShared is not configured."
      this.emit()
      return
    }
    this.stopped = false
    this.statusValue = "connecting"
    this.lastErrorValue = undefined
    this.connectNow()
  }

  status(): Record<string, unknown> {
    return {
      status: this.statusValue,
      space: this.store.space,
      peer: this.store.peer,
      serverUrl: this.url,
      peers: this.peersValue,
      lastError: this.lastErrorValue,
      lastSyncAt: this.lastSyncAtValue,
      connectedAt: this.connectedAtValue,
      queued: this.store.state().pending.length,
      conflicts: Object.keys(this.store.state().conflicts).length,
      config: {
        mode: this.config.mode,
        enabled: this.config.enabled,
        syncSeconds: this.config.syncSeconds,
        dataDir: this.config.dataDir,
        warnings: this.config.warnings,
      },
    }
  }

  peers(): PeerInfo[] {
    return [...this.peersValue]
  }

  notePut(input: NoteInput, expectedRev?: number): Note {
    const note = this.store.putNote(input, expectedRev)
    this.dispatch({ type: "note.put", note: input, expectedRev })
    return note
  }

  noteDelete(id: string, expectedRev?: number): Note {
    const note = this.store.deleteNote(id, expectedRev)
    this.dispatch({ type: "note.delete", id, expectedRev })
    return note
  }

  todoPut(input: TodoInput, expectedRev?: number): Todo {
    const todo = this.store.putTodo(input, expectedRev)
    this.dispatch({ type: "todo.put", todo: input, expectedRev })
    return todo
  }

  todoDelete(id: string, expectedRev?: number): Todo {
    const todo = this.store.deleteTodo(id, expectedRev)
    this.dispatch({ type: "todo.delete", id, expectedRev })
    return todo
  }

  messageSend(input: {
    text: string
    to?: string
    kind: MessageKind
    replyTo?: string
  }): Message {
    const message = this.store.addMessage({
      id: randomUUID(),
      text: input.text,
      to: input.to,
      kind: input.kind,
      replyTo: input.replyTo,
    })
    this.dispatch({
      type: "message.send",
      message: {
        id: message.id,
        text: message.text,
        to: message.to,
        kind: message.kind,
        replyTo: message.replyTo,
      },
    })
    return message
  }

  async inbox(
    waitSeconds: number,
    signal: AbortSignal | undefined,
    afterSeq?: number,
  ): Promise<{ messages: Message[]; cursor: number }> {
    const state = this.store.state()
    let cursor = afterSeq ?? state.cursor
    const deadline = Date.now() + Math.max(0, waitSeconds) * 1000
    while (true) {
      const messages = state.messages.filter(
        (message) => message.seq > cursor && !message.pending && this.isForMe(message),
      )
      if (messages.length > 0) {
        const next = state.messages.reduce((max, message) => Math.max(max, message.seq), cursor)
        return { messages, cursor: next }
      }
      if (Date.now() >= deadline || signal?.aborted) {
        return { messages: [], cursor }
      }
      await this.waitForChange(Math.min(500, Math.max(0, deadline - Date.now())), signal)
    }
  }

  history(limit: number): Message[] {
    const state = this.store.state()
    return state.messages.filter((message) => this.isForMe(message)).slice(-limit)
  }

  syncNow(): void {
    if (this.statusValue !== "connected") return
    this.send({
      t: "op",
      opID: randomUUID(),
      op: { type: "sync.req", sinceSeq: this.store.state().syncCursor },
    })
  }

  async rooms(timeoutMs = this.config.requestTimeoutMs): Promise<RoomSummary[]> {
    if (this.statusValue !== "connected") return []
    if (this.roomsWaiter) return []
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.roomsWaiter = undefined
        resolve([])
      }, timeoutMs)
      this.roomsWaiter = { resolve, timer }
      this.send({ t: "rooms" })
    })
  }

  private isForMe(message: Message): boolean {
    if (!message.to) return true
    return (
      message.to === this.peer.id ||
      message.to.toLowerCase() === this.peer.name.toLowerCase()
    )
  }

  private connectNow(): void {
    if (this.stopped) return
    if (!this.url || !this.token) {
      this.statusValue = "disabled"
      this.lastErrorValue = "server.url and server.token are required"
      this.emit()
      return
    }
    if (this.connecting) return
    this.closeSocket("reconnecting")
    this.clearTimers()
    this.connecting = true
    this.statusValue = this.attempts > 0 ? "reconnecting" : "connecting"
    this.emit()

    const WS = (globalThis as { WebSocket?: typeof WebSocket }).WebSocket
    if (!WS) {
      this.connecting = false
      this.statusValue = "error"
      this.lastErrorValue = "This OpenCode runtime does not provide a global WebSocket."
      this.emit()
      return
    }

    let socket: WebSocket
    try {
      socket = new WS(this.url)
    } catch (error) {
      this.connecting = false
      this.lastErrorValue = error instanceof Error ? error.message : String(error)
      this.statusValue = "error"
      this.emit()
      this.scheduleReconnect()
      return
    }
    this.socket = socket

    socket.onopen = () => {
      this.connecting = false
      this.sendHello()
    }
    socket.onmessage = (event: MessageEvent) => {
      this.onData(event.data)
    }
    socket.onerror = () => {
      this.lastErrorValue = "WebSocket error"
    }
    socket.onclose = (event: CloseEvent) => {
      this.connecting = false
      if (this.socket !== socket) return
      this.socket = undefined
      this.stopTimers()
      this.peersValue = []
      this.awaitingSnapshot = false
      if (this.stopped) return
      if (AUTH_FAILURE_CODES.has(event.code)) {
        this.statusValue = "error"
        this.lastErrorValue =
          event.reason || "The server rejected the token or protocol version. Check openshared.json."
        this.emit()
        return
      }
      this.statusValue = "reconnecting"
      this.lastErrorValue = event.reason || `Connection closed (${event.code})`
      this.emit()
      this.scheduleReconnect()
    }
  }

  private sendHello(): void {
    this.awaitingSnapshot = true
    this.send({
      t: "hello",
      protocol: PROTOCOL_VERSION,
      space: this.store.space,
      peer: this.store.peer,
      token: this.token ?? "",
    })
  }

  private onData(raw: unknown): void {
    let value: unknown
    try {
      value = JSON.parse(String(raw))
    } catch {
      log.warn("Ignoring a non-JSON frame from the server.")
      return
    }
    if (!isServerMessage(value)) return
    const message = value

    switch (message.t) {
      case "welcome": {
        this.statusValue = "connected"
        this.attempts = 0
        this.lastErrorValue = undefined
        this.connectedAtValue = new Date().toISOString()
        this.peersValue = Array.isArray(message.peers) ? message.peers : []
        this.startTimers()
        this.emit()
        break
      }
      case "snapshot": {
        this.store.applySnapshot(message)
        this.lastSyncAtValue = new Date().toISOString()
        if (this.awaitingSnapshot) {
          this.awaitingSnapshot = false
          this.flushPending()
        }
        this.emit()
        break
      }
      case "sync": {
        this.store.applySnapshot(message)
        this.lastSyncAtValue = new Date().toISOString()
        this.emit()
        break
      }
      case "delta": {
        if (message.note) this.store.applyNote(message.note)
        if (message.todo) this.store.applyTodo(message.todo)
        if (message.message) this.store.applyMessage(message.message)
        this.emit()
        break
      }
      case "ack": {
        if (message.opID) this.store.dequeue(message.opID)
        if (message.id && message.seq) this.store.confirmMessage(message.id, message.seq)
        this.emit()
        break
      }
      case "presence": {
        this.peersValue = Array.isArray(message.peers) ? message.peers : []
        this.emit()
        break
      }
      case "rooms": {
        const waiter = this.roomsWaiter
        if (waiter) {
          clearTimeout(waiter.timer)
          this.roomsWaiter = undefined
          waiter.resolve(Array.isArray(message.rooms) ? message.rooms : [])
        }
        break
      }
      case "error": {
        if (message.opID) this.store.dequeue(message.opID)
        if (message.code === "conflict") {
          const id = message.note?.id ?? message.todo?.id ?? "unknown"
          if (message.note) this.store.forceNote(message.note)
          if (message.todo) this.store.forceTodo(message.todo)
          this.store.conflict(id, message.message, message.note ?? message.todo)
        }
        this.lastErrorValue = `${message.code}: ${message.message}`
        log.warn(`Server error: ${message.code}: ${message.message}`)
        this.emit()
        break
      }
      case "pong":
        break
      default:
        break
    }
  }

  private flushPending(): void {
    const state = this.store.state()
    for (const entry of state.pending) {
      this.send({ t: "op", opID: entry.opID, op: entry.op })
    }
  }

  private dispatch(op: ClientOp): void {
    const entry = this.store.enqueue(op)
    if (this.statusValue === "connected" && !this.awaitingSnapshot) {
      this.send({ t: "op", opID: entry.opID, op: entry.op })
    }
    this.emit()
  }

  private send(message: unknown): boolean {
    const socket = this.socket
    if (!socket || socket.readyState !== 1) return false
    try {
      socket.send(JSON.stringify(message))
      return true
    } catch (error) {
      log.warn("Could not send to the server:", error)
      return false
    }
  }

  private closeSocket(reason: string): void {
    const socket = this.socket
    this.socket = undefined
    this.connecting = false
    if (!socket) return
    try {
      socket.close(1000, reason)
    } catch {
      // already closed
    }
  }

  private scheduleReconnect(): void {
    if (this.stopped) return
    this.attempts += 1
    const delay = Math.min(30_000, 1000 * 2 ** Math.min(this.attempts, 5)) + Math.floor(Math.random() * 500)
    this.statusValue = "reconnecting"
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = undefined
      this.connectNow()
    }, delay)
    this.emit()
  }

  private startTimers(): void {
    this.stopTimers()
    this.pingTimer = setInterval(() => {
      this.send({ t: "ping", at: Date.now() })
    }, 20_000)
    this.syncTimer = setInterval(() => {
      this.syncNow()
    }, Math.max(5, this.config.syncSeconds) * 1000)
  }

  private stopTimers(): void {
    if (this.pingTimer) clearInterval(this.pingTimer)
    if (this.syncTimer) clearInterval(this.syncTimer)
    this.pingTimer = undefined
    this.syncTimer = undefined
  }

  private clearTimers(): void {
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer)
    this.reconnectTimer = undefined
    this.stopTimers()
  }

  private emit(): void {
    for (const listener of this.listeners) {
      try {
        listener()
      } catch {
        // a broken waiter must not break the engine
      }
    }
  }

  private waitForChange(timeoutMs: number, signal: AbortSignal | undefined): Promise<void> {
    return new Promise((resolve) => {
      let settled = false
      const finish = (): void => {
        if (settled) return
        settled = true
        clearTimeout(timer)
        this.listeners.delete(onChange)
        signal?.removeEventListener("abort", finish)
        resolve()
      }
      const onChange = (): void => finish()
      const timer = setTimeout(finish, timeoutMs)
      this.listeners.add(onChange)
      if (signal) {
        if (signal.aborted) finish()
        else signal.addEventListener("abort", finish, { once: true })
      }
    })
  }
}
