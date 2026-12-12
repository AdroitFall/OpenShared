export const PROTOCOL_VERSION = 1

export interface PeerInfo {
  id: string
  name: string
  version: string
}

export interface Note {
  id: string
  title: string
  body: string
  tags: string[]
  author: PeerInfo
  createdAt: string
  updatedAt: string
  rev: number
  deleted?: boolean
}

export interface Todo {
  id: string
  text: string
  done: boolean
  author: PeerInfo
  createdAt: string
  updatedAt: string
  rev: number
  deleted?: boolean
}

export type MessageKind = "chat" | "handoff" | "request" | "reply"

export interface Message {
  id: string
  seq: number
  from: PeerInfo
  to?: string
  kind: MessageKind
  text: string
  sentAt: string
  replyTo?: string
  pending?: boolean
}

export interface NoteInput {
  id: string
  title: string
  body: string
  tags: string[]
}

export interface TodoInput {
  id: string
  text: string
  done: boolean
}

export interface MessageInput {
  id: string
  text: string
  to?: string
  kind: MessageKind
  replyTo?: string
}

export type ClientOp =
  | { type: "note.put"; note: NoteInput; expectedRev?: number }
  | { type: "note.delete"; id: string; expectedRev?: number }
  | { type: "todo.put"; todo: TodoInput; expectedRev?: number }
  | { type: "todo.delete"; id: string; expectedRev?: number }
  | { type: "message.send"; message: MessageInput }
  | { type: "sync.req"; sinceSeq: number }

export interface RoomSummary {
  space: string
  peers: number
  notes: number
  todos: number
  messages: number
  updatedAt: string
}

export type ClientWireMessage =
  | { t: "hello"; protocol: number; space: string; peer: PeerInfo; token: string }
  | { t: "op"; opID: string; op: ClientOp }
  | { t: "ping"; at: number }
  | { t: "rooms" }

export type ServerWireMessage =
  | {
      t: "welcome"
      protocol: number
      space: string
      serverTime: string
      peers: PeerInfo[]
      room: { notes: number; todos: number; messages: number; seq: number }
      retention: number
    }
  | { t: "snapshot"; notes: Note[]; todos: Todo[]; messages: Message[]; seq: number }
  | { t: "delta"; note?: Note; todo?: Todo; message?: Message }
  | { t: "ack"; opID?: string; id?: string; seq?: number }
  | { t: "presence"; peers: PeerInfo[] }
  | { t: "rooms"; rooms: RoomSummary[] }
  | { t: "sync"; notes: Note[]; todos: Todo[]; messages: Message[]; seq: number }
  | { t: "pong"; at: number }
  | {
      t: "error"
      code: string
      message: string
      opID?: string
      note?: Note
      todo?: Todo
    }

export function isServerMessage(value: unknown): value is ServerWireMessage {
  return Boolean(value && typeof value === "object" && typeof (value as { t?: unknown }).t === "string")
}

export function isPeer(value: unknown): value is PeerInfo {
  if (!value || typeof value !== "object") return false
  const peer = value as Record<string, unknown>
  return typeof peer.id === "string" && typeof peer.name === "string"
}
