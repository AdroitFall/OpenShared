import type { Deps, ToolSpec } from "./deps.ts"
import { messageTool } from "./messages.ts"
import { noteTool, todoTool } from "./notes.ts"
import { spaceTool, syncTool } from "./spaces.ts"
import { redact } from "../log.ts"
import { ConflictError } from "../merge.ts"
import type { PluginContext } from "./deps.ts"

export const NAMESPACE = {
  name: "openshared",
  description:
    "Shared notes, todos, AI-to-AI messages and presence for this OpenShared space. Additive: it does not change your own notes, instructions, sessions or existing tools.",
}

const TOOLS: ToolSpec[] = [spaceTool, noteTool, todoTool, messageTool, syncTool]

function render(value: unknown): string {
  if (typeof value === "string") return value
  if (value === undefined) return "ok"
  try {
    return JSON.stringify(value, null, 2)
  } catch {
    return String(value)
  }
}

export async function registerTools(
  ctx: PluginContext,
  deps: Deps,
): Promise<{ dispose: () => Promise<void> }> {
  return ctx.tool.transform((editor) => {
    editor.namespace(NAMESPACE)
    for (const spec of TOOLS) {
      editor.add({
        name: spec.name,
        description: spec.description,
        options: { namespace: NAMESPACE.name, codemode: true },
        input: spec.input as any,
        async execute(input: unknown, context: unknown) {
          try {
            const result = await spec.run(
              (input ?? {}) as Record<string, unknown>,
              context as Parameters<ToolSpec["run"]>[1],
              deps,
            )
            return { content: redact(render(result)) }
          } catch (error) {
            if (error instanceof ConflictError && error.current) {
              throw new Error(
                redact(
                  `${error.message}\nCurrent value:\n${JSON.stringify(error.current, null, 2)}`,
                ),
              )
            }
            const message = error instanceof Error ? error.message : String(error)
            throw new Error(redact(message))
          }
        },
      })
    }
  })
}
