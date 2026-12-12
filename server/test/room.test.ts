import { describe, expect, it } from "bun:test"
import { Room, RoomError } from "../src/room.js"
import type { PeerInfo } from "../src/protocol.js"

const peer: PeerInfo = { id: "p1", name: "tester", version: "0.1.0" }
const limits = { maxNoteBytes: 1024, maxMessageBytes: 512, messageRetention: 3 }

function room(): Room {
  return new Room("default", limits)
}

describe("room", () => {
  it("increments note revisions and rejects stale writes", () => {
    const value = room()
    const first = value.putNote({ id: "n1", body: "one" }, peer)
    expect(first.rev).toBe(1)
    expect(() => value.putNote({ id: "n1", body: "two" }, peer, 0)).toThrow(RoomError)
    const second = value.putNote({ id: "n1", body: "two" }, peer, 1)
    expect(second.rev).toBe(2)
  })

  it("creates tombstones", () => {
    const value = room()
    value.putNote({ id: "n1", body: "one" }, peer)
    const deleted = value.deleteNote("n1", peer, 1)
    expect(deleted.deleted).toBe(true)
    expect(deleted.rev).toBe(2)
  })

  it("keeps todos and their revisions separate", () => {
    const value = room()
    value.putTodo({ id: "t1", text: "ship", done: false }, peer)
    const done = value.putTodo({ id: "t1", text: "ship", done: true }, peer, 1)
    expect(done.done).toBe(true)
    expect(done.rev).toBe(2)
  })

  it("assigns message sequences and deduplicates ids", () => {
    const value = room()
    const first = value.addMessage({ id: "m1", text: "one" }, peer)
    const duplicate = value.addMessage({ id: "m1", text: "again" }, peer)
    const second = value.addMessage({ id: "m2", text: "two" }, peer)
    expect(first.message.seq).toBe(1)
    expect(duplicate.created).toBe(false)
    expect(second.message.seq).toBe(2)
  })

  it("applies retention to messages while keeping the sequence", () => {
    const value = room()
    value.addMessage({ id: "m1", text: "one" }, peer)
    value.addMessage({ id: "m2", text: "two" }, peer)
    value.addMessage({ id: "m3", text: "three" }, peer)
    value.addMessage({ id: "m4", text: "four" }, peer)
    expect(value.snapshot().messages.map((message) => message.id)).toEqual(["m2", "m3", "m4"])
    expect(value.snapshot().seq).toBe(4)
  })

  it("round-trips through JSON", () => {
    const value = room()
    value.putNote({ id: "n1", title: "Title", body: "one", tags: ["x"] }, peer)
    value.addMessage({ id: "m1", text: "hello" }, peer)
    const restored = Room.fromJSON(JSON.parse(JSON.stringify(value.toJSON())), limits)
    expect(restored.snapshot().notes[0].body).toBe("one")
    expect(restored.snapshot().seq).toBe(1)
  })

  it("validates ids and payload sizes", () => {
    const value = room()
    expect(() => value.putNote({ id: "bad id", body: "x" }, peer)).toThrow(RoomError)
    expect(() => value.putNote({ id: "n1", body: "x".repeat(2048) }, peer)).toThrow(RoomError)
  })
})
