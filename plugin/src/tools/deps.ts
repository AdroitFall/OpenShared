import type { Plugin } from "@opencode/plugin"
import type { OpenSharedConfig } from "../config.ts"
import type { Engine } from "../engine.ts"
import type { Store } from "../store.ts"

export type PluginContext = Parameters<ReturnType<typeof Plugin.define>["setup"]>[0]

export interface ToolContext {
  signal?: AbortSignal
  sessionID?: string
  [key: string]: unknown
}

export type ToolInput = Record<string, unknown>

export interface Deps {
  ctx: PluginContext
  config: OpenSharedConfig
  store: Store
  engine: Engine
}

export interface ToolSpec {
  name: string
  description: string
  input: unknown
  run: (input: ToolInput, context: ToolContext, deps: Deps) => Promise<unknown>
}

export function text(input: ToolInput, key: string): string | undefined {
  const value = input[key]
  if (typeof value !== "string") return undefined
  const trimmed = value.trim()
  return trimmed === "" ? undefined : trimmed
}

export function requiredText(input: ToolInput, key: string): string {
  const value = text(input, key)
  if (!value) throw new Error(`${key} is required.`)
  return value
}

export function integer(input: ToolInput, key: string, fallback: number, min: number, max: number): number {
  const value = input[key]
  const parsed = typeof value === "number" ? value : typeof value === "string" ? Number(value) : NaN
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(parsed)))
}

export function optionalInteger(input: ToolInput, key: string): number | undefined {
  const value = input[key]
  if (value === undefined || value === null || value === "") return undefined
  const parsed = typeof value === "number" ? value : Number(value)
  return Number.isFinite(parsed) ? Math.trunc(parsed) : undefined
}

export function boolean(input: ToolInput, key: string, fallback: boolean): boolean {
  const value = input[key]
  return typeof value === "boolean" ? value : fallback
}

export function stringList(input: ToolInput, key: string): string[] {
  const value = input[key]
  if (value === undefined || value === null) return []
  const list = Array.isArray(value) ? value : String(value).split(",")
  return [...new Set(list.map((entry) => String(entry).trim()).filter(Boolean))]
}

export function short(value: string, limit = 160): string {
  const oneLine = value.replace(/\s+/g, " ").trim()
  return oneLine.length > limit ? `${oneLine.slice(0, limit - 1)}…` : oneLine
}

export function iso(value: string): string {
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? value : date.toISOString()
}
