import { afterEach, describe, expect, it } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { ConflictError } from "../src/merge.ts"
import { Store } from "../src/store.ts"

const dirs: string[] = []

async function makeStore(): Promise<Store> {
  const dir = await mkdtemp(join(tmpdir(), "openshared-store-"))
  dirs.push(dir)
  const store = new Store({ dataDir: dir, peerName: "tester", retention: 50, space: "default" })
  await store.init()
  return store
}

afterEach(async () => {
  while (dirs.length > 0) {
    const dir = dirs.pop()
    if (dir) await rm(dir, { recursive: true, force: true })
  }
})

describe("store", () => {
  it("creates and updates notes with revisions", async () => {
    const store = await makeStore()
    const first = store.putNote({ id: "n1", title: "Hi", body: "one", tags: [] }, undefined)
    expect(first.rev).toBe(1)
    const second = store.putNote({ id: "n1", title: "Hi", body: "two", tags: ["x"] }, 1)
    expect(second.rev).toBe(2)
    expect(store.state().notes.n1.body).toBe("two")
  })

  it("rejects stale expected revisions", async () => {
    const store = await makeStore()
    store.putNote({ id: "n1", title: "Hi", body: "one", tags: [] }, undefined)
    expect(() => store.putNote({ id: "n1", title: "Hi", body: "two", tags: [] }, 0)).toThrow(ConflictError)
  })

  it("persists notes and pending operations", async () => {
    const store = await makeStore()
    const note = store.putNote({ id: "n1", title: "Hi", body: "one", tags: [] }, undefined)
    store.enqueue({ type: "note.put", note: { id: note.id, title: note.title, body: note.body, tags: [] } })
    await store.flush()

    const reopened = new Store({ dataDir: store.dataDir, peerName: "tester", retention: 50, space: "default" })
    await reopened.init()
    expect(reopened.state().notes.n1.body).toBe("one")
    expect(reopened.state().pending).toHaveLength(1)
    expect(reopened.peer.id).toBe(store.peer.id)
  })

  it("tracks tombstones and message cursors", async () => {
    const store = await makeStore()
    store.putNote({ id: "n1", title: "Hi", body: "one", tags: [] }, undefined)
    const tombstone = store.deleteNote("n1", 1)
    expect(tombstone.deleted).toBe(true)
    expect(tombstone.rev).toBe(2)
    const message = store.addMessage({ id: "m1", text: "hello", kind: "chat" })
    store.confirmMessage(message.id, 7)
    store.setCursor(7)
    expect(store.state().messages[0].seq).toBe(7)
    expect(store.state().cursor).toBe(7)
  })
})
