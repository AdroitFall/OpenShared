import type { Message, Note, Todo } from "./protocol.ts"

export class ConflictError extends Error {
  readonly current?: Note | Todo

  constructor(message: string, current?: Note | Todo) {
    super(message)
    this.name = "ConflictError"
    this.current = current
  }
}

function newer(
  a: { rev: number; updatedAt: string; author?: { id: string } },
  b: { rev: number; updatedAt: string; author?: { id: string } },
): boolean {
  if (a.rev !== b.rev) return a.rev > b.rev
  const aTime = Date.parse(a.updatedAt)
  const bTime = Date.parse(b.updatedAt)
  if (Number.isFinite(aTime) && Number.isFinite(bTime) && aTime !== bTime) return aTime > bTime
  if (a.updatedAt !== b.updatedAt) return a.updatedAt > b.updatedAt
  return (a.author?.id ?? "") > (b.author?.id ?? "")
}

/** Keeps the deterministic winner for a note or todo. */
export function pickNewest<T extends { rev: number; updatedAt: string; author?: { id: string } }>(
  current: T | undefined,
  incoming: T,
): T {
  if (!current) return incoming
  return newer(incoming, current) ? incoming : current
}

export function mergeMessages(current: Message[], incoming: Message[], retention: number): Message[] {
  const byID = new Map<string, Message>()
  for (const message of current) byID.set(message.id, message)
  for (const message of incoming) {
    const existing = byID.get(message.id)
    if (!existing) {
      byID.set(message.id, message)
      continue
    }
    // A server-confirmed sequence always wins over a local pending message.
    if (existing.seq === 0 && message.seq > 0) byID.set(message.id, message)
  }
  const all = [...byID.values()]
  const confirmed = all
    .filter((message) => message.seq > 0)
    .sort((a, b) => a.seq - b.seq || a.id.localeCompare(b.id))
  const pending = all
    .filter((message) => message.seq === 0)
    .sort((a, b) => a.sentAt.localeCompare(b.sentAt) || a.id.localeCompare(b.id))
  const ordered = [...confirmed, ...pending]
  return retention > 0 ? ordered.slice(-retention) : ordered
}

export function noteConflictText(note: Note | Todo): string {
  return note.rev > 0 ? `current rev is ${note.rev}` : "no current value"
}
