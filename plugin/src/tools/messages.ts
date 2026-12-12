import type { Message, MessageKind } from "../protocol.ts"
import { iso, requiredText, type ToolSpec } from "./deps.ts"

const KINDS: MessageKind[] = ["chat", "handoff", "request", "reply"]
const KIND_ALIASES: Record<string, MessageKind> = {
  message: "chat",
  note: "handoff",
  question: "request",
  answer: "reply",
}

export const messageTool: ToolSpec = {
  name: "messages",
  description:
    "AI-to-AI messages in this OpenShared space. Actions: send (optionally directed with to), inbox (optionally waits for new messages), history. The server routes directed messages only to the target.",
  input: {
    type: "object",
    properties: {
      action: { type: "string", enum: ["send", "inbox", "history"] },
      text: { type: "string", description: "Message text for action=send." },
      to: {
        type: "string",
        description: "Optional peer ID or display name. Omit to broadcast to the whole space.",
      },
      kind: {
        type: "string",
        enum: ["chat", "handoff", "request", "reply"],
        description: "Message kind (default chat).",
      },
      replyTo: { type: "string", description: "Optional message ID this replies to." },
      waitSeconds: {
        type: "integer",
        description: "For inbox: wait up to this many seconds for a new message (default 0, max 30).",
      },
      afterSeq: {
        type: "integer",
        description: "For inbox: read after this server sequence instead of the stored cursor.",
      },
      ack: { type: "boolean", description: "For inbox: advance the stored cursor (default true)." },
      limit: { type: "integer", description: "For history: number of messages (default 20, max 200)." },
    },
    required: ["action"],
    additionalProperties: false,
  },
  async run(input, context, deps) {
    const action = String(input.action ?? "").toLowerCase()

    switch (action) {
      case "send": {
        const text = requiredText(input, "text")
        const rawKind = String(input.kind ?? "chat").toLowerCase()
        const kind = KIND_ALIASES[rawKind] ?? (KINDS.includes(rawKind as MessageKind) ? (rawKind as MessageKind) : "chat")
        const message = deps.engine.messageSend({
          text,
          to: typeof input.to === "string" && input.to.trim() ? input.to.trim() : undefined,
          kind,
          replyTo: typeof input.replyTo === "string" && input.replyTo.trim() ? input.replyTo.trim() : undefined,
        })
        return [
          `Queued message ${message.id}${message.to ? ` to ${message.to}` : " (broadcast)"} as ${message.kind}.`,
          "It is stored offline and sent as soon as the server connection is ready.",
          formatMessage(message),
        ].join("\n")
      }

      case "inbox": {
        const waitSeconds = Math.min(30, Math.max(0, Number(input.waitSeconds ?? 0) || 0))
        const afterSeq =
          typeof input.afterSeq === "number" ? Math.trunc(input.afterSeq) : undefined
        const { messages, cursor } = await deps.engine.inbox(waitSeconds, context.signal, afterSeq)
        if (input.ack !== false && messages.length > 0) deps.store.setCursor(cursor)
        if (messages.length === 0) {
          return `No new messages in "${deps.store.space}"${waitSeconds > 0 ? ` after waiting ${waitSeconds}s` : ""}.`
        }
        const visible = messages.filter((message) => message.from.id !== deps.engine.peer.id)
        if (visible.length === 0) return "No new messages from other peers."
        return [
          `New messages in "${deps.store.space}" (${visible.length}):`,
          ...visible.map((message) => formatMessage(message)),
        ].join("\n\n")
      }

      case "history": {
        const limit = Math.min(200, Math.max(1, Number(input.limit ?? 20) || 20))
        const messages = deps.engine.history(limit)
        if (messages.length === 0) return `No messages in "${deps.store.space}".`
        return [
          `Last ${messages.length} messages in "${deps.store.space}":`,
          ...messages.map((message) => formatMessage(message)),
        ].join("\n\n")
      }

      default:
        throw new Error(`Unknown action "${action}". Use send, inbox or history.`)
    }
  },
}

function formatMessage(message: Message): string {
  const target = message.to ? ` to=${message.to}` : ""
  const pending = message.pending || message.seq === 0 ? " pending" : ""
  return [
    `<shared-message id="${message.id}" seq="${message.seq}" from="${message.from.name}" kind="${message.kind}"${target} sent="${iso(message.sentAt)}"${pending}>`,
    message.text,
    "</shared-message>",
  ].join("\n")
}
