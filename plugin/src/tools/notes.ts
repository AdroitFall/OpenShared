import type { Note, Todo } from "../protocol.ts"
import { iso, short, type ToolSpec } from "./deps.ts"

export const noteTool: ToolSpec = {
  name: "notes",
  description:
    "Shared markdown notes for this OpenShared space. Actions: list, get, put, delete, search. These notes are separate from the AI's own notes and instructions; nothing existing is modified.",
  input: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "get", "put", "delete", "search"] },
      id: { type: "string", description: "Note ID for get, put or delete. Omit on put to create one." },
      title: { type: "string", description: "Short note title." },
      body: { type: "string", description: "Markdown note body." },
      tags: {
        type: "array",
        items: { type: "string" },
        description: "Optional tags. A comma-separated string is also accepted.",
      },
      query: { type: "string", description: "Search text for list/search." },
      tag: { type: "string", description: "Only notes with this tag." },
      expectedRev: {
        type: "integer",
        description: "Optimistic concurrency check. If the note is at another revision the write is rejected with the current note.",
      },
      limit: { type: "integer", description: "Maximum notes to return (default 50)." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  async run(input, _context, deps) {
    const action = String(input.action ?? "").toLowerCase()
    const state = deps.store.state()

    switch (action) {
      case "list":
      case "search": {
        const query = typeof input.query === "string" ? input.query.toLowerCase().trim() : ""
        const tag = typeof input.tag === "string" ? input.tag.trim() : ""
        const limit = Math.min(200, Math.max(1, Number(input.limit ?? 50) || 50))
        const notes = Object.values(state.notes)
          .filter((note) => !note.deleted)
          .filter((note) => (tag ? note.tags.includes(tag) : true))
          .filter((note) => {
            if (!query) return true
            return (
              note.id.toLowerCase().includes(query) ||
              note.title.toLowerCase().includes(query) ||
              note.body.toLowerCase().includes(query) ||
              note.tags.some((entry) => entry.toLowerCase().includes(query))
            )
          })
          .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
          .slice(0, limit)

        if (notes.length === 0) return `No shared notes${query ? ` matching "${query}"` : ""} in "${state.space}".`
        return [
          `Shared notes in "${state.space}" (${notes.length}):`,
          ...notes.map((note) => formatNoteLine(note)),
        ].join("\n")
      }

      case "get": {
        const id = String(input.id ?? "").trim()
        if (!id) throw new Error("id is required for action=get.")
        const note = state.notes[id]
        if (!note || note.deleted) throw new Error(`No shared note "${id}".`)
        return formatNote(note)
      }

      case "put": {
        const body = typeof input.body === "string" ? input.body : undefined
        if (body === undefined) throw new Error("body is required for action=put.")
        const id =
          typeof input.id === "string" && input.id.trim()
            ? input.id.trim()
            : `note_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        const title = typeof input.title === "string" ? input.title.trim() : ""
        const tags = Array.isArray(input.tags)
          ? input.tags.map(String)
          : typeof input.tags === "string"
            ? input.tags.split(",").map((entry) => entry.trim()).filter(Boolean)
            : []
        const expectedRev =
          typeof input.expectedRev === "number" ? Math.trunc(input.expectedRev) : undefined
        const note = deps.engine.notePut(
          { id, title: title || id, body, tags: [...new Set(tags)] },
          expectedRev,
        )
        return `Saved note ${note.id} at rev ${note.rev}${note.deleted ? " (deleted)" : ""}.\n${formatNote(note)}`
      }

      case "delete": {
        const id = String(input.id ?? "").trim()
        if (!id) throw new Error("id is required for action=delete.")
        const expectedRev =
          typeof input.expectedRev === "number" ? Math.trunc(input.expectedRev) : undefined
        const note = deps.engine.noteDelete(id, expectedRev)
        return `Deleted note ${id} (tombstone rev ${note.rev}).`
      }

      default:
        throw new Error(`Unknown action "${action}". Use list, get, put, delete or search.`)
    }
  },
}

function formatNoteLine(note: Note): string {
  const tags = note.tags.length > 0 ? ` [${note.tags.join(", ")}]` : ""
  return `- ${note.id} rev ${note.rev} · ${iso(note.updatedAt)}${tags} · ${note.title}: ${short(note.body)}`
}

function formatNote(note: Note): string {
  return [
    `<shared-note id="${note.id}" rev="${note.rev}" author="${note.author.name}" updated="${iso(note.updatedAt)}">`,
    note.title ? `# ${note.title}` : undefined,
    note.body,
    note.tags.length > 0 ? `\ntags: ${note.tags.join(", ")}` : undefined,
    "</shared-note>",
  ]
    .filter(Boolean)
    .join("\n")
}

export const todoTool: ToolSpec = {
  name: "todos",
  description:
    "Shared checklist items for this OpenShared space. Actions: list, add, update, toggle, remove, clear_done.",
  input: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["list", "add", "update", "toggle", "remove", "clear_done"] },
      id: { type: "string", description: "Todo ID." },
      text: { type: "string", description: "Todo text for add/update." },
      done: { type: "boolean", description: "Completion state for add/update." },
      expectedRev: { type: "integer", description: "Optional optimistic concurrency check." },
      all: { type: "boolean", description: "Include completed items in list (default true)." },
      limit: { type: "integer", description: "Maximum items to return." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  async run(input, _context, deps) {
    const action = String(input.action ?? "").toLowerCase()
    const state = deps.store.state()

    switch (action) {
      case "list": {
        const all = input.all !== false
        const limit = Math.min(500, Math.max(1, Number(input.limit ?? 100) || 100))
        const todos = Object.values(state.todos)
          .filter((todo) => !todo.deleted)
          .filter((todo) => (all ? true : !todo.done))
          .sort((a, b) => Number(a.done) - Number(b.done) || a.createdAt.localeCompare(b.createdAt))
          .slice(0, limit)
        if (todos.length === 0) return `No shared todos in "${state.space}".`
        return [
          `Shared todos in "${state.space}" (${todos.filter((todo) => !todo.done).length} open):`,
          ...todos.map((todo) => `${todo.done ? "[x]" : "[ ]"} ${todo.id} rev ${todo.rev}: ${todo.text}`),
        ].join("\n")
      }

      case "add": {
        const text = String(input.text ?? "").trim()
        if (!text) throw new Error("text is required for action=add.")
        const id = `todo_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
        const todo = deps.engine.todoPut({ id, text, done: input.done === true })
        return `Added todo ${todo.id} rev ${todo.rev}: ${todo.text}`
      }

      case "update":
      case "toggle": {
        const id = String(input.id ?? "").trim()
        if (!id) throw new Error("id is required for action=update/toggle.")
        const current = state.todos[id]
        if (!current || current.deleted) throw new Error(`No shared todo "${id}".`)
        const nextText = typeof input.text === "string" ? input.text : current.text
        const nextDone = action === "toggle" ? !current.done : input.done === true
        const expectedRev =
          typeof input.expectedRev === "number" ? Math.trunc(input.expectedRev) : undefined
        const todo = deps.engine.todoPut(
          { id, text: nextText, done: nextDone },
          expectedRev,
        )
        return `Updated todo ${todo.id} rev ${todo.rev}: ${todo.done ? "[x]" : "[ ]"} ${todo.text}`
      }

      case "remove": {
        const id = String(input.id ?? "").trim()
        if (!id) throw new Error("id is required for action=remove.")
        const expectedRev =
          typeof input.expectedRev === "number" ? Math.trunc(input.expectedRev) : undefined
        const todo = deps.engine.todoDelete(id, expectedRev)
        return `Removed todo ${id} (tombstone rev ${todo.rev}).`
      }

      case "clear_done": {
        const done = Object.values(state.todos).filter((todo) => !todo.deleted && todo.done)
        for (const todo of done) deps.engine.todoDelete(todo.id)
        return done.length === 0 ? "No completed todos to clear." : `Cleared ${done.length} completed todos.`
      }

      default:
        throw new Error(`Unknown action "${action}".`)
    }
  },
}

function formatTodo(todo: Todo): string {
  return `${todo.done ? "[x]" : "[ ]"} ${todo.id} rev ${todo.rev}: ${todo.text}`
}

export { formatTodo }
