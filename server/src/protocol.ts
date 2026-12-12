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
}

export interface RoomSummary {
  space: string
  peers: number
  notes: number
  todos: number
  messages: number
  updatedAt: string
}

export type ClientOp =
  | { type: "note.put"; note: Note; expectedRev?: number }
  | { type: "note.delete"; id: string; expectedRev?: number }
  | { type: "todo.put"; todo: Todo; expectedRev?: number }
  | { type: "todo.delete"; id: string; expectedRev?: number }
  | { type: "message.send"; message: Message }
  | { type: "sync.req"; sinceSeq: number }

export type ClientWireMessage =
  | { t: "hello"; protocol: number; space: string; peer: PeerInfo; token: string }
  | { t: "op"; opID: string; op: ClientOp }
  | { t: "ping"; at: number }
  | { t: "rooms" }
