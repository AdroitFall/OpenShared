import { describe, expect, it } from "bun:test"
import { mergeMessages, pickNewest } from "../src/merge.ts"
import type { Message, Note } from "../src/protocol.ts"

function note(rev: number, updatedAt: string, author = "a"): Note {
  return {
    id: "n",
    title: "t",
    body: "b",
    tags: [],
    author: { id: author, name: author, version: "0.1.0" },
    createdAt: updatedAt,
    updatedAt,
    rev,
  }
}

function message(id: string, seq: number, sentAt = "2026-01-01T00:00:00.000Z"): Message {
  return {
    id,
    seq,
    from: { id: "p", name: "peer", version: "0.1.0" },
    kind: "chat",
    text: id,
    sentAt,
  }
}

describe("merge", () => {
  it("keeps the highest revision", () => {
    const current = note(1, "2026-01-01T00:00:00.000Z")
    const incoming = note(2, "2026-01-01T00:00:00.000Z")
    expect(pickNewest(current, incoming).rev).toBe(2)
  })

  it("breaks equal revisions by update time", () => {
    expect(pickNewest(note(2, "2026-01-01T00:00:00.000Z"), note(2, "2026-01-02T00:00:00.000Z")).updatedAt).toBe(
      "2026-01-02T00:00:00.000Z",
    )
  })

  it("deduplicates messages and prefers server sequence", () => {
    const local = message("m1", 0)
    const confirmed = message("m1", 4)
    const merged = mergeMessages([local], [confirmed], 500)
    expect(merged).toHaveLength(1)
    expect(merged[0].seq).toBe(4)
  })

  it("orders confirmed messages by sequence and applies retention", () => {
    const merged = mergeMessages(
      [message("a", 2), message("b", 1), message("c", 3)],
      [],
      2,
    )
    expect(merged.map((entry) => entry.id)).toEqual(["a", "c"])
  })
})
