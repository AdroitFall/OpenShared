import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { randomUUID } from "node:crypto"
import type { ClientOp, Message, Note, NoteInput, PeerInfo, Todo, TodoInput } from "./protocol.ts"
import { ConflictError, mergeMessages, pickNewest } from "./merge.ts"

export interface PendingOperation {
  opID: string
  op: ClientOp
  at: string
}

export interface ConflictEntry {
  id: string
  reason: string
  at: string
  current?: Note | Todo
}

export interface SpaceState {
  version: 1
  space: string
  notes: Record<string, Note>
  todos: Record<string, Todo>
  messages: Message[]
  cursor: number
  syncCursor: number
  pending: PendingOperation[]
  conflicts: Record<string, ConflictEntry>
  updatedAt: string
}

interface DeviceState {
  version: 1
  peerId: string
  createdAt: string
}

interface SettingsState {
  version: 1
  space?: string
}

const VERSION = "0.1.1"
const SPACE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/

function emptySpace(space: string): SpaceState {
  return {
    version: 1,
    space,
    notes: {},
    todos: {},
    messages: [],
    cursor: 0,
    syncCursor: 0,
    pending: [],
    conflicts: {},
    updatedAt: new Date().toISOString(),
  }
}

function normalizeSpace(space: string, value: unknown): SpaceState {
  const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {}
  const state = emptySpace(space)
  if (raw.notes && typeof raw.notes === "object") state.notes = raw.notes as Record<string, Note>
  if (raw.todos && typeof raw.todos === "object") state.todos = raw.todos as Record<string, Todo>
  if (Array.isArray(raw.messages)) state.messages = raw.messages as Message[]
  if (typeof raw.cursor === "number") state.cursor = raw.cursor
  if (typeof raw.syncCursor === "number") state.syncCursor = raw.syncCursor
  if (Array.isArray(raw.pending)) state.pending = raw.pending as PendingOperation[]
  if (raw.conflicts && typeof raw.conflicts === "object") {
    state.conflicts = raw.conflicts as Record<string, ConflictEntry>
  }
  if (typeof raw.updatedAt === "string") state.updatedAt = raw.updatedAt
  return state
}

function mergeSpace(target: SpaceState, source: SpaceState): void {
  for (const [id, note] of Object.entries(source.notes)) {
    target.notes[id] = pickNewest(target.notes[id], note)
  }
  for (const [id, todo] of Object.entries(source.todos)) {
    target.todos[id] = pickNewest(target.todos[id], todo)
  }
  target.messages = mergeMessages(target.messages, source.messages, Number.MAX_SAFE_INTEGER)
  target.cursor = Math.max(target.cursor, source.cursor)
  target.syncCursor = Math.max(target.syncCursor, source.syncCursor)
  const pending = new Map(target.pending.map((entry) => [entry.opID, entry]))
  for (const entry of source.pending) pending.set(entry.opID, entry)
  target.pending = [...pending.values()].sort((a, b) => a.at.localeCompare(b.at))
  target.conflicts = { ...source.conflicts, ...target.conflicts }
  if (source.updatedAt > target.updatedAt) target.updatedAt = source.updatedAt
}

export class Store {
  readonly dataDir: string
  readonly peerName: string
  readonly retention: number

  private device!: DeviceState
  private settings: SettingsState = { version: 1 }
  private readonly states = new Map<string, SpaceState>()
  private readonly timers = new Map<string, ReturnType<typeof setTimeout>>()
  private readonly writes = new Map<string, Promise<void>>()
  private activeSpace: string

  constructor(options: {
    dataDir: string
    peerName: string
    retention: number
    space: string
  }) {
    this.dataDir = options.dataDir
    this.peerName = options.peerName
    this.retention = options.retention
    this.activeSpace = options.space
  }

  async init(): Promise<void> {
    await mkdir(join(this.dataDir, "spaces"), { recursive: true })
    this.device = await this.loadDevice()
    this.settings = await this.loadSettings()
    if (this.settings.space && SPACE_RE.test(this.settings.space)) {
      this.activeSpace = this.settings.space
    }
    await this.loadSpace(this.activeSpace)
  }

  get peer(): PeerInfo {
    return { id: this.device.peerId, name: this.peerName, version: VERSION }
  }

  get space(): string {
    return this.activeSpace
  }

  async setSpace(space: string): Promise<SpaceState> {
    if (!SPACE_RE.test(space)) throw new Error(`Invalid space "${space}".`)
    this.activeSpace = space
    this.settings = { version: 1, space }
    await atomicWrite(this.settingsPath(), JSON.stringify(this.settings, null, 2))
    return this.loadSpace(space)
  }

  async loadSpace(space: string): Promise<SpaceState> {
    const existing = this.states.get(space)
    if (existing) return existing
    let state = emptySpace(space)
    try {
      const text = await readFile(this.spacePath(space), "utf8")
      state = normalizeSpace(space, JSON.parse(text))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error
      }
    }
    this.states.set(space, state)
    return state
  }

  state(space = this.activeSpace): SpaceState {
    const state = this.states.get(space)
    if (!state) throw new Error(`Space ${space} is not loaded.`)
    return state
  }

  save(space = this.activeSpace, immediate = false): void {
    const state = this.states.get(space)
    if (!state) return
    state.updatedAt = new Date().toISOString()
    const timer = this.timers.get(space)
    if (timer) clearTimeout(timer)
    if (immediate) {
      this.timers.delete(space)
      void this.queueWrite(space)
      return
    }
    this.timers.set(
      space,
      setTimeout(() => {
        this.timers.delete(space)
        void this.queueWrite(space)
      }, 250),
    )
  }

  async flush(): Promise<void> {
    for (const [space, timer] of this.timers) {
      clearTimeout(timer)
      this.timers.delete(space)
      await this.queueWrite(space)
    }
    await Promise.all(this.writes.values())
  }

  putNote(
    input: NoteInput,
    expectedRev: number | undefined,
    space = this.activeSpace,
  ): Note {
    const state = this.state(space)
    const existing = state.notes[input.id]
    if (expectedRev !== undefined && (existing?.rev ?? 0) !== expectedRev) {
      throw new ConflictError(
        `Note ${input.id} changed while you were editing it (${existing ? `current rev ${existing.rev}` : "no current note"}).`,
        existing,
      )
    }
    const now = new Date().toISOString()
    const note: Note = {
      id: input.id,
      title: input.title,
      body: input.body,
      tags: input.tags,
      author: this.peer,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      rev: (existing?.rev ?? 0) + 1,
      deleted: false,
    }
    state.notes[note.id] = note
    this.save(space)
    return note
  }

  deleteNote(id: string, expectedRev: number | undefined, space = this.activeSpace): Note {
    const state = this.state(space)
    const existing = state.notes[id]
    if (expectedRev !== undefined && (existing?.rev ?? 0) !== expectedRev) {
      throw new ConflictError(
        `Note ${id} changed while you were deleting it (${existing ? `current rev ${existing.rev}` : "no current note"}).`,
        existing,
      )
    }
    const now = new Date().toISOString()
    const note: Note = {
      id,
      title: existing?.title ?? "",
      body: "",
      tags: existing?.tags ?? [],
      author: this.peer,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      rev: (existing?.rev ?? 0) + 1,
      deleted: true,
    }
    state.notes[id] = note
    this.save(space)
    return note
  }

  putTodo(input: TodoInput, expectedRev: number | undefined, space = this.activeSpace): Todo {
    const state = this.state(space)
    const existing = state.todos[input.id]
    if (expectedRev !== undefined && (existing?.rev ?? 0) !== expectedRev) {
      throw new ConflictError(
        `Todo ${input.id} changed (${existing ? `current rev ${existing.rev}` : "no current todo"}).`,
        existing,
      )
    }
    const now = new Date().toISOString()
    const todo: Todo = {
      id: input.id,
      text: input.text,
      done: input.done,
      author: this.peer,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      rev: (existing?.rev ?? 0) + 1,
      deleted: false,
    }
    state.todos[input.id] = todo
    this.save(space)
    return todo
  }

  deleteTodo(id: string, expectedRev: number | undefined, space = this.activeSpace): Todo {
    const state = this.state(space)
    const existing = state.todos[id]
    if (expectedRev !== undefined && (existing?.rev ?? 0) !== expectedRev) {
      throw new ConflictError(
        `Todo ${id} changed (${existing ? `current rev ${existing.rev}` : "no current todo"}).`,
        existing,
      )
    }
    const now = new Date().toISOString()
    const todo: Todo = {
      id,
      text: existing?.text ?? "",
      done: existing?.done ?? false,
      author: this.peer,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      rev: (existing?.rev ?? 0) + 1,
      deleted: true,
    }
    state.todos[id] = todo
    this.save(space)
    return todo
  }

  addMessage(
    input: { id: string; text: string; to?: string; kind: Message["kind"]; replyTo?: string },
    space = this.activeSpace,
  ): Message {
    const state = this.state(space)
    const existing = state.messages.find((message) => message.id === input.id)
    if (existing) return existing
    const message: Message = {
      id: input.id,
      seq: 0,
      from: this.peer,
      to: input.to,
      kind: input.kind,
      text: input.text,
      sentAt: new Date().toISOString(),
      replyTo: input.replyTo,
      pending: true,
    }
    state.messages = mergeMessages(state.messages, [message], this.retention)
    this.save(space)
    return message
  }

  applyNote(note: Note, space = this.activeSpace): Note {
    const state = this.state(space)
    const winner = pickNewest(state.notes[note.id], note)
    state.notes[note.id] = winner
    this.save(space)
    return winner
  }

  applyTodo(todo: Todo, space = this.activeSpace): Todo {
    const state = this.state(space)
    const winner = pickNewest(state.todos[todo.id], todo)
    state.todos[todo.id] = winner
    this.save(space)
    return winner
  }

  forceNote(note: Note, space = this.activeSpace): void {
    const state = this.state(space)
    state.notes[note.id] = note
    this.save(space)
  }

  forceTodo(todo: Todo, space = this.activeSpace): void {
    const state = this.state(space)
    state.todos[todo.id] = todo
    this.save(space)
  }

  applyMessage(message: Message, space = this.activeSpace): Message {
    const state = this.state(space)
    state.messages = mergeMessages(state.messages, [message], this.retention)
    state.syncCursor = Math.max(state.syncCursor, message.seq || 0)
    this.save(space)
    return message
  }

  confirmMessage(id: string, seq: number, space = this.activeSpace): void {
    const state = this.state(space)
    const message = state.messages.find((entry) => entry.id === id)
    if (!message || message.seq > 0) return
    const confirmed = { ...message, seq, pending: false }
    state.messages = mergeMessages(
      state.messages.filter((entry) => entry.id !== id),
      [confirmed],
      this.retention,
    )
    state.syncCursor = Math.max(state.syncCursor, seq)
    this.save(space)
  }

  applySnapshot(
    data: { notes: Note[]; todos: Todo[]; messages: Message[]; seq: number },
    space = this.activeSpace,
  ): void {
    const state = this.state(space)
    for (const note of data.notes) state.notes[note.id] = pickNewest(state.notes[note.id], note)
    for (const todo of data.todos) state.todos[todo.id] = pickNewest(state.todos[todo.id], todo)
    state.messages = mergeMessages(state.messages, data.messages, this.retention)
    state.syncCursor = Math.max(state.syncCursor, data.seq)
    this.save(space)
  }

  setCursor(cursor: number, space = this.activeSpace): void {
    const state = this.state(space)
    state.cursor = Math.max(state.cursor, cursor)
    this.save(space)
  }

  enqueue(op: ClientOp, space = this.activeSpace): PendingOperation {
    const state = this.state(space)
    const entry: PendingOperation = { opID: randomUUID(), op, at: new Date().toISOString() }
    state.pending.push(entry)
    this.save(space)
    return entry
  }

  dequeue(opID: string, space = this.activeSpace): void {
    const state = this.state(space)
    state.pending = state.pending.filter((entry) => entry.opID !== opID)
    this.save(space)
  }

  conflict(id: string, reason: string, current?: Note | Todo, space = this.activeSpace): void {
    const state = this.state(space)
    state.conflicts[id] = { id, reason, at: new Date().toISOString(), current }
    this.save(space)
  }

  clearConflict(id: string, space = this.activeSpace): void {
    const state = this.state(space)
    delete state.conflicts[id]
    this.save(space)
  }

  private async queueWrite(space: string): Promise<void> {
    const previous = this.writes.get(space) ?? Promise.resolve()
    const next = previous.then(() => this.writeSpace(space)).catch(() => undefined)
    this.writes.set(space, next)
    await next
  }

  private async writeSpace(space: string): Promise<void> {
    const state = this.states.get(space)
    if (!state) return
    const file = this.spacePath(space)
    try {
      const disk = normalizeSpace(space, JSON.parse(await readFile(file, "utf8")))
      const merged = normalizeSpace(space, JSON.parse(JSON.stringify(state)))
      mergeSpace(merged, disk)
      mergeSpace(merged, state)
      this.states.set(space, merged)
      await atomicWrite(file, JSON.stringify(merged, null, 2))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      await atomicWrite(file, JSON.stringify(state, null, 2))
    }
  }

  private spacePath(space: string): string {
    if (!SPACE_RE.test(space)) throw new Error(`Invalid space "${space}".`)
    return join(this.dataDir, "spaces", `${space}.json`)
  }

  private settingsPath(): string {
    return join(this.dataDir, "settings.json")
  }

  private async loadDevice(): Promise<DeviceState> {
    const file = join(this.dataDir, "device.json")
    try {
      const value = JSON.parse(await readFile(file, "utf8")) as Record<string, unknown>
      if (typeof value.peerId === "string" && value.peerId.length > 0) {
        return { version: 1, peerId: value.peerId, createdAt: String(value.createdAt ?? "") }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
    }
    const device: DeviceState = {
      version: 1,
      peerId: `peer_${randomUUID().replaceAll("-", "").slice(0, 16)}`,
      createdAt: new Date().toISOString(),
    }
    await atomicWrite(file, JSON.stringify(device, null, 2))
    return device
  }

  private async loadSettings(): Promise<SettingsState> {
    try {
      const value = JSON.parse(await readFile(this.settingsPath(), "utf8")) as Record<string, unknown>
      return { version: 1, space: typeof value.space === "string" ? value.space : undefined }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error
      return { version: 1 }
    }
  }
}

async function atomicWrite(file: string, text: string): Promise<void> {
  const tmp = `${file}.${process.pid}.${Date.now()}.${Math.random().toString(16).slice(2)}.tmp`
  await writeFile(tmp, text, { encoding: "utf8", mode: 0o600 })
  try {
    await rename(tmp, file)
  } catch {
    await rm(file, { force: true })
    await rename(tmp, file)
  }
  try {
    await chmod(file, 0o600)
  } catch {
    // Windows and some filesystems do not support chmod; the user profile is already protected.
  }
}
