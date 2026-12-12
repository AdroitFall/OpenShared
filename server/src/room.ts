import type { Message, MessageKind, Note, PeerInfo, RoomSummary, Todo } from "./protocol.js"

export class RoomError extends Error {
  readonly code: string
  readonly current?: Note | Todo

  constructor(code: string, message: string, current?: Note | Todo) {
    super(message)
    this.name = "RoomError"
    this.code = code
    this.current = current
  }
}

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const KINDS: MessageKind[] = ["chat", "handoff", "request", "reply"]

export interface RoomLimits {
  maxNoteBytes: number
  maxMessageBytes: number
  messageRetention: number
}

export class Room {
  readonly space: string
  private readonly limits: RoomLimits
  private notes = new Map<string, Note>()
  private todos = new Map<string, Todo>()
  private messages: Message[] = []
  private seq = 0
  updatedAt = new Date().toISOString()

  constructor(space: string, limits: RoomLimits) {
    this.space = space
    this.limits = limits
  }

  static fromJSON(value: unknown, limits: RoomLimits): Room {
    const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {}
    const room = new Room(String(raw.space ?? "default"), limits)
    if (Array.isArray(raw.notes)) {
      for (const note of raw.notes as Note[]) if (note?.id) room.notes.set(note.id, note)
    }
    if (Array.isArray(raw.todos)) {
      for (const todo of raw.todos as Todo[]) if (todo?.id) room.todos.set(todo.id, todo)
    }
    if (Array.isArray(raw.messages)) room.messages = (raw.messages as Message[]).slice(-limits.messageRetention)
    if (typeof raw.seq === "number" && Number.isFinite(raw.seq)) room.seq = Math.trunc(raw.seq)
    if (typeof raw.updatedAt === "string") room.updatedAt = raw.updatedAt
    return room
  }

  toJSON(): Record<string, unknown> {
    return {
      version: 1,
      space: this.space,
      notes: [...this.notes.values()],
      todos: [...this.todos.values()],
      messages: this.messages,
      seq: this.seq,
      updatedAt: this.updatedAt,
    }
  }

  summary(peers: number): RoomSummary {
    return {
      space: this.space,
      peers,
      notes: [...this.notes.values()].filter((note) => !note.deleted).length,
      todos: [...this.todos.values()].filter((todo) => !todo.deleted).length,
      messages: this.messages.length,
      updatedAt: this.updatedAt,
    }
  }

  snapshot(): { notes: Note[]; todos: Todo[]; messages: Message[]; seq: number } {
    return {
      notes: [...this.notes.values()],
      todos: [...this.todos.values()],
      messages: this.messages.slice(-this.limits.messageRetention),
      seq: this.seq,
    }
  }

  syncSince(sinceSeq: number): { notes: Note[]; todos: Todo[]; messages: Message[]; seq: number } {
    return {
      notes: [...this.notes.values()],
      todos: [...this.todos.values()],
      messages: this.messages.filter((message) => message.seq > sinceSeq),
      seq: this.seq,
    }
  }

  putNote(
    input: { id: string; title?: string; body: string; tags?: string[] },
    peer: PeerInfo,
    expectedRev?: number,
  ): Note {
    validateID(input.id, "note.id")
    if (typeof input.body !== "string") throw new RoomError("invalid", "note.body must be a string.")
    if (Buffer.byteLength(input.body, "utf8") > this.limits.maxNoteBytes) {
      throw new RoomError("too_large", `note.body exceeds ${this.limits.maxNoteBytes} bytes.`)
    }
    const title = typeof input.title === "string" ? input.title.slice(0, 300) : ""
    const tags = Array.isArray(input.tags)
      ? [...new Set(input.tags.map((tag) => String(tag).trim()).filter(Boolean))].slice(0, 64)
      : []
    const existing = this.notes.get(input.id)
    if (expectedRev !== undefined && (existing?.rev ?? 0) !== expectedRev) {
      throw new RoomError(
        "conflict",
        `Note ${input.id} is at rev ${existing?.rev ?? 0}, not ${expectedRev}.`,
        existing,
      )
    }
    const now = new Date().toISOString()
    const note: Note = {
      id: input.id,
      title,
      body: input.body,
      tags,
      author: peer,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      rev: (existing?.rev ?? 0) + 1,
      deleted: false,
    }
    this.notes.set(note.id, note)
    this.touch()
    return note
  }

  deleteNote(id: string, peer: PeerInfo, expectedRev?: number): Note {
    validateID(id, "note.id")
    const existing = this.notes.get(id)
    if (expectedRev !== undefined && (existing?.rev ?? 0) !== expectedRev) {
      throw new RoomError(
        "conflict",
        `Note ${id} is at rev ${existing?.rev ?? 0}, not ${expectedRev}.`,
        existing,
      )
    }
    const now = new Date().toISOString()
    const note: Note = {
      id,
      title: existing?.title ?? "",
      body: "",
      tags: existing?.tags ?? [],
      author: peer,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      rev: (existing?.rev ?? 0) + 1,
      deleted: true,
    }
    this.notes.set(id, note)
    this.touch()
    return note
  }

  putTodo(
    input: { id: string; text: string; done?: boolean },
    peer: PeerInfo,
    expectedRev?: number,
  ): Todo {
    validateID(input.id, "todo.id")
    const text = String(input.text ?? "").trim()
    if (!text) throw new RoomError("invalid", "todo.text is required.")
    if (Buffer.byteLength(text, "utf8") > 20000) {
      throw new RoomError("too_large", "todo.text is too long.")
    }
    const existing = this.todos.get(input.id)
    if (expectedRev !== undefined && (existing?.rev ?? 0) !== expectedRev) {
      throw new RoomError(
        "conflict",
        `Todo ${input.id} is at rev ${existing?.rev ?? 0}, not ${expectedRev}.`,
        existing,
      )
    }
    const now = new Date().toISOString()
    const todo: Todo = {
      id: input.id,
      text,
      done: input.done === true,
      author: peer,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      rev: (existing?.rev ?? 0) + 1,
      deleted: false,
    }
    this.todos.set(todo.id, todo)
    this.touch()
    return todo
  }

  deleteTodo(id: string, peer: PeerInfo, expectedRev?: number): Todo {
    validateID(id, "todo.id")
    const existing = this.todos.get(id)
    if (expectedRev !== undefined && (existing?.rev ?? 0) !== expectedRev) {
      throw new RoomError(
        "conflict",
        `Todo ${id} is at rev ${existing?.rev ?? 0}, not ${expectedRev}.`,
        existing,
      )
    }
    const now = new Date().toISOString()
    const todo: Todo = {
      id,
      text: existing?.text ?? "",
      done: existing?.done ?? false,
      author: peer,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      rev: (existing?.rev ?? 0) + 1,
      deleted: true,
    }
    this.todos.set(id, todo)
    this.touch()
    return todo
  }

  addMessage(
    input: { id: string; text: string; to?: string; kind?: MessageKind; replyTo?: string },
    peer: PeerInfo,
  ): { message: Message; created: boolean } {
    validateID(input.id, "message.id")
    const existing = this.messages.find((message) => message.id === input.id)
    if (existing) return { message: existing, created: false }
    const text = String(input.text ?? "")
    if (!text.trim()) throw new RoomError("invalid", "message.text is required.")
    if (Buffer.byteLength(text, "utf8") > this.limits.maxMessageBytes) {
      throw new RoomError("too_large", `message.text exceeds ${this.limits.maxMessageBytes} bytes.`)
    }
    const kind = KINDS.includes(input.kind as MessageKind) ? (input.kind as MessageKind) : "chat"
    const now = new Date().toISOString()
    this.seq += 1
    const message: Message = {
      id: input.id,
      seq: this.seq,
      from: peer,
      to: typeof input.to === "string" && input.to.trim() ? input.to.trim().slice(0, 128) : undefined,
      kind,
      text,
      sentAt: now,
      replyTo:
        typeof input.replyTo === "string" && input.replyTo.trim()
          ? input.replyTo.trim().slice(0, 128)
          : undefined,
    }
    this.messages.push(message)
    if (this.messages.length > this.limits.messageRetention) {
      this.messages = this.messages.slice(-this.limits.messageRetention)
    }
    this.touch()
    return { message, created: true }
  }

  private touch(): void {
    this.updatedAt = new Date().toISOString()
  }
}

function validateID(value: string, field: string): void {
  if (typeof value !== "string" || !ID_RE.test(value)) {
    throw new RoomError("invalid", `${field} must match ${ID_RE}.`)
  }
}
